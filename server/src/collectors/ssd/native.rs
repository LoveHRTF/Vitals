//! Convert IOKit device buffers into the existing disk detail API format.
use serde_json::{json, Value};
use std::ffi::CString;

extern "C" {
    fn vitals_smart(
        bsd: *const libc::c_char,
        health: *mut u8,
        identify: *mut u8,
        thresholds: *mut u8,
        failed: *mut i32,
        errors: *mut i32,
        capacity: *mut i64,
        block: *mut i64,
    ) -> i32;
}

pub(super) fn read(bsd: &str) -> Option<Value> {
    let name = CString::new(bsd).ok()?;
    let (mut data, mut id, mut thresholds) = ([0; 512], [0; 4096], [0; 512]);
    let (mut failed, mut errors, mut size, mut block) = (-1, -1, 0, 0);
    // SAFETY: buffers match smart.c, live for this synchronous call and are not retained.
    let kind = unsafe {
        vitals_smart(
            name.as_ptr(),
            data.as_mut_ptr(),
            id.as_mut_ptr(),
            thresholds.as_mut_ptr(),
            &mut failed,
            &mut errors,
            &mut size,
            &mut block,
        )
    };
    let mut report = match kind {
        1 => nvme(&data, &id)?,
        2 => ata(&data, &id, &thresholds, failed)?,
        _ => return None,
    };
    if errors >= 0 {
        report["ata_smart_error_log"] = json!({"summary":{"count":errors}});
    }
    report["device"]["name"] = json!(format!("/dev/{bsd}"));
    report["local_time"] = json!({"time_t": chrono::Utc::now().timestamp()});
    if size > 0 {
        report["user_capacity"] = json!({"bytes":size});
    }
    if block > 0 && report.get("logical_block_size").is_none() {
        report["logical_block_size"] = json!(block);
    }
    Some(report)
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .trim_matches([' ', '\0'])
        .to_owned()
}

fn word(data: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([data[offset], data[offset + 1]])
}

fn nvme(data: &[u8; 512], id: &[u8; 4096]) -> Option<Value> {
    if data.iter().all(|&b| b == 0) || data.iter().all(|&b| b == 255) {
        return None;
    }
    let mut log = json!({
        "critical_warning":data[0], "available_spare":data[3],
        "available_spare_threshold":data[4], "percentage_used":data[5]
    });
    let celsius = |k: u16| (k != 0 && k != u16::MAX).then_some(i32::from(k) - 273);
    if let Some(t) = celsius(word(data, 1)) {
        log["temperature"] = json!(t);
    }
    // NVMe SMART / Health Information log page 02h, little-endian 128-bit counters.
    for (index, key) in [
        "data_units_read",
        "data_units_written",
        "host_reads",
        "host_writes",
        "controller_busy_time",
        "power_cycles",
        "power_on_hours",
        "unsafe_shutdowns",
        "media_errors",
        "num_err_log_entries",
    ]
    .iter()
    .enumerate()
    {
        let start = 32 + 16 * index;
        let n = u128::from_le_bytes(data[start..start + 16].try_into().unwrap());
        log[*key] = match u64::try_from(n) {
            Ok(n) => json!(n),
            Err(_) => json!(n as f64),
        };
    }
    let version = u32::from_le_bytes(id[80..84].try_into().unwrap());
    let mut report = json!({
        "device":{"protocol":"NVMe","type":"nvme"},
        "model_name":text(&id[24..64]),"serial_number":text(&id[4..24]),"firmware_version":text(&id[64..72]),
        "smart_status":{"passed":data[0]==0}, "nvme_smart_health_information_log":log
    });
    report["power_on_time"] =
        json!({"hours":report["nvme_smart_health_information_log"]["power_on_hours"]});
    report["power_cycle_count"] =
        report["nvme_smart_health_information_log"]["power_cycles"].clone();
    if version != 0 && version != u32::MAX {
        report["nvme_version"] =
            json!({"string":format!("{}.{}.{}",version>>16,(version>>8)&255,version&255)});
    }
    let sensors: Vec<_> = (200..216)
        .step_by(2)
        .filter_map(|offset| celsius(word(data, offset)))
        .collect();
    let log = &mut report["nvme_smart_health_information_log"];
    if !sensors.is_empty() {
        log["temperature_sensors"] = json!(sensors);
    }
    for (offset, key) in [(192, "warning_temp_time"), (196, "critical_comp_time")] {
        let minutes = u32::from_le_bytes(data[offset..offset + 4].try_into().unwrap());
        if minutes != 0 {
            log[key] = json!(minutes);
        }
    }
    Some(report)
}

fn ata(data: &[u8; 512], id: &[u8; 4096], thresholds: &[u8; 512], failed: i32) -> Option<Value> {
    let string = |bytes: &[u8]| {
        let mut buf = bytes.to_vec();
        for pair in buf.chunks_exact_mut(2) {
            pair.swap(0, 1);
        }
        text(&buf)
    };
    let mut report = json!({
        "device":{"protocol":"ATA","type":"ata"},
        "model_name":string(&id[54..94]),"serial_number":string(&id[20..40]),"firmware_version":string(&id[46..54])
    });
    if failed >= 0 {
        report["smart_status"] = json!({"passed":failed==0});
    }
    if data[367] & 0x10 != 0 {
        let status = match data[363] >> 4 {
            0 => "Completed without error or no self-test recorded",
            1 => "Aborted by host",
            2 => "Interrupted by host reset",
            3 => "Fatal or unknown error",
            4 => "Unknown test failure",
            5 => "Electrical failure",
            6 => "Servo failure",
            7 => "Read failure",
            8 => "Handling damage",
            15 => "In progress",
            _ => "Unknown",
        };
        report["ata_smart_data"] =
            json!({"self_test":{"status":{"value":data[363],"string":status}}});
    }
    let sector = word(id, 106 * 2);
    if sector & 0xc000 == 0x4000 {
        let bytes = if sector & 0x1000 != 0 {
            u64::from(u32::from_le_bytes(id[234..238].try_into().unwrap())) * 2
        } else {
            512
        };
        if bytes >= 512 && bytes.is_power_of_two() {
            report["logical_block_size"] = json!(bytes);
            report["physical_block_size"] =
                json!(bytes << if sector & 0x2000 != 0 { sector & 15 } else { 0 });
        }
    }
    // ATA IDENTIFY words 168, 222 and 217: form factor, transport and rotation rate.
    let form = word(id, 168 * 2) & 15;
    if let Some(name) = [
        "",
        "5.25 inches",
        "3.5 inches",
        "2.5 inches",
        "1.8 inches",
        "< 1.8 inches",
        "mSATA",
        "M.2",
        "MicroSSD",
        "CFast",
    ]
    .get(form as usize)
    .filter(|s| !s.is_empty())
    {
        report["form_factor"] = json!({"name":name,"ata_value":form});
    }
    let transport = word(id, 222 * 2);
    if transport >> 12 == 1 {
        let versions = [
            "", "1.0a", "II", "2.5", "2.6", "3.0", "3.1", "3.2", "3.3", "3.4", "3.5",
        ];
        if let Some(index) = (1..versions.len())
            .rev()
            .find(|bit| transport & (1 << bit) != 0)
        {
            report["sata_version"] = json!({"string":format!("SATA {}",versions[index])});
        }
    }
    let rpm = word(id, 217 * 2);
    if rpm == 1 {
        report["rotation_rate"] = json!(0);
    }
    if (0x401..=0xfffe).contains(&rpm) {
        report["rotation_rate"] = json!(rpm);
    }
    // ATA SMART attributes occupy 30 twelve-byte records following the revision word.
    let mut table = Vec::new();
    for a in data[2..362].chunks_exact(12) {
        let key = a[0];
        if key == 0 || key == 255 {
            continue;
        }
        let mut raw = [0; 8];
        raw[..6].copy_from_slice(&a[5..11]);
        let raw = u64::from_le_bytes(raw);
        let name = match key {
            5 => "Reallocated_Sector_Ct",
            9 => "Power_On_Hours",
            12 => "Power_Cycle_Count",
            177 => "Wear_Leveling_Count",
            179 => "Used_Rsvd_Blk_Cnt_Tot",
            181 => "Program_Fail_Cnt_Total",
            182 => "Erase_Fail_Count_Total",
            183 => "Runtime_Bad_Block",
            187 => "Reported_Uncorrect",
            190 => "Airflow_Temperature_Cel",
            194 => "Temperature_Celsius",
            195 => "Hardware_ECC_Recovered",
            199 => "UDMA_CRC_Error_Count",
            235 => "POR_Recovery_Count",
            241 => "Total_LBAs_Written",
            242 => "Total_LBAs_Read",
            _ => "Vendor_specific",
        };
        let mut row = json!({"id":key,"name":name,"value":a[3],"worst":a[4],"raw":{"value":raw},
            "flags":{"string":format!("0x{:04x}",word(a,1))}});
        if let Some(t) = thresholds[2..362].chunks_exact(12).find(|r| r[0] == key) {
            row["thresh"] = json!(t[1]);
            if t[1] > 0 && t[1] < 254 {
                if a[3] <= t[1] {
                    row["when_failed"] = json!("FAILING_NOW");
                } else if a[4] <= t[1] {
                    row["when_failed"] = json!("In_the_past");
                }
            }
        }
        match key {
            9 => report["power_on_time"] = json!({"hours":raw & 0xffff_ffff}),
            12 => report["power_cycle_count"] = json!(raw),
            _ => {}
        }
        table.push(row);
    }
    if table.is_empty() && failed < 0 {
        return None;
    }
    report["ata_smart_attributes"] = json!({"table":table});
    Some(report)
}

#[cfg(test)]
mod tests {
    use super::super::parse_report;
    use super::*;

    #[test]
    fn nvme_native_counters_and_identity() {
        let mut data = [0; 512];
        let mut id = [0; 4096];
        id[24..32].copy_from_slice(b"Test SSD");
        data[1..3].copy_from_slice(&314u16.to_le_bytes());
        data[3] = 99;
        data[5] = 3;
        data[48..64].copy_from_slice(&1_000_000u128.to_le_bytes());
        data[128..144].copy_from_slice(&1200u128.to_le_bytes());
        let report = nvme(&data, &id).unwrap();
        let disk = parse_report("disk0", &report).unwrap();
        assert_eq!(disk.model, "Test SSD");
        assert_eq!(disk.temp_c, Some(41.0));
        assert_eq!(disk.tb_written, Some(0.512));
        assert_eq!(disk.poh, Some(1200.0));
        assert_eq!(disk.life_pct, Some(97.0));
        assert_eq!(disk.overall, "PASSED");
    }

    #[test]
    fn invalid_and_missing_readings() {
        let id = [0; 4096];
        assert!(nvme(&[0; 512], &id).is_none());
        assert!(nvme(&[255; 512], &id).is_none());
        assert!(ata(&[0; 512], &id, &[0; 512], -1).is_none());
        let mut data = [0; 512];
        data[0] = 4;
        data[5] = 110;
        let disk = parse_report("disk0", &nvme(&data, &id).unwrap()).unwrap();
        assert_eq!(disk.overall, "FAILED");
        assert_eq!(disk.temp_c, None);
        assert_eq!(disk.life_pct, Some(0.0));
    }

    #[test]
    fn ata_word_order_and_attributes() {
        let mut data = [0; 512];
        let mut id = [0; 4096];
        id[336] = 3;
        id[444..446].copy_from_slice(&0x10ffu16.to_le_bytes());
        id[54..62].copy_from_slice(b"eTtsS DS");
        let mut thresholds = [0; 512];
        thresholds[14..16].copy_from_slice(&[177, 10]);
        for (index, (key, value, raw)) in [
            (177, 97, 9u64),
            (190, 68, 47),
            (9, 96, 3500),
            (241, 99, 39_062_500_000),
        ]
        .into_iter()
        .enumerate()
        {
            let offset = 2 + 12 * index;
            data[offset] = key;
            data[offset + 3] = value;
            data[offset + 4] = value;
            data[offset + 5..offset + 11].copy_from_slice(&raw.to_le_bytes()[..6]);
        }
        let report = ata(&data, &id, &thresholds, -1).unwrap();
        assert_eq!(report["sata_version"]["string"], "SATA 3.2");
        assert_eq!(report["form_factor"]["name"], "2.5 inches");
        assert_eq!(report["ata_smart_attributes"]["table"][0]["thresh"], 10);
        let disk = parse_report("disk5", &report).unwrap();
        assert_eq!(disk.model, "Test SSD");
        assert_eq!(disk.overall, "");
        assert_eq!(disk.temp_c, Some(47.0));
        assert_eq!(disk.poh, Some(3500.0));
        assert_eq!(disk.life_pct, Some(97.0));
        assert_eq!(disk.tb_written, Some(20.0));
    }

    #[test]
    fn nvme_extended_counters_and_sensors() {
        let mut data = [0; 512];
        data[32..48].copy_from_slice(&(1u128 << 65).to_le_bytes());
        data[200..202].copy_from_slice(&310u16.to_le_bytes());
        let report = nvme(&data, &[0; 4096]).unwrap();
        let log = &report["nvme_smart_health_information_log"];
        assert_eq!(log["data_units_read"].as_f64(), Some((1u128 << 65) as f64));
        assert_eq!(log["temperature_sensors"], json!([37]));
    }
}
