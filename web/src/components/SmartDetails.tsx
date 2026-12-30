import { useEffect, useState } from 'react'
import { api } from '../api'
import { tr } from '../i18n'
import type { SsdInfo } from '../types'

interface Attribute {
  id: number
  name: string
  value?: number
  worst?: number
  thresh?: number
  flags?: { string?: string }
  when_failed?: string
  raw?: { string?: string; value?: number }
}

interface Report {
  device?: { protocol?: string; type?: string }
  user_capacity?: { bytes?: number }
  logical_block_size?: number
  physical_block_size?: number
  rotation_rate?: number
  form_factor?: { name?: string }
  nvme_version?: { string?: string }
  sata_version?: { string?: string }
  local_time?: { time_t?: number }
  power_cycle_count?: number
  nvme_smart_health_information_log?: Record<string, unknown>
  ata_smart_attributes?: { table?: Attribute[] }
  ata_smart_error_log?: { summary?: { count?: number } }
  ata_smart_data?: { self_test?: { status?: { string?: string } } }
}

type Field = [string, string | number | undefined | null, boolean?]
function Fields({ rows }: { rows: Field[] }) {
  return <div className="smart-fields">
    {rows.map(([name, value, alert]) => value == null || value === '' ? null : (
      <div className="kv" key={name}>
        <span className="k">{name}</span><span className="v" style={alert ? {color: 'var(--red)'} : undefined}>{value}</span>
      </div>
    ))}
  </div>
}

function nvmeFields(log: Record<string, unknown>): Field[] {
  const labels: Record<string, string> = {
    available_spare_threshold: tr('Spare threshold (%)', '备用空间阈值 (%)'),
    data_units_read: tr('Data units read', '读取数据单元'),
    data_units_written: tr('Data units written', '写入数据单元'),
    host_reads: tr('Host read commands', '主机读取命令'),
    host_writes: tr('Host write commands', '主机写入命令'),
    controller_busy_time: tr('Controller busy (min)', '控制器繁忙时间 (分钟)'),
    unsafe_shutdowns: tr('Unsafe shutdowns', '异常关机次数'),
    num_err_log_entries: tr('Error log entries', '错误日志条数'),
    warning_temp_time: tr('Warning temperature (min)', '警告温度时长 (分钟)'),
    critical_comp_time: tr('Critical temperature (min)', '临界温度时长 (分钟)'),
    temperature_sensors: tr('Temperature sensors (°C)', '温度传感器 (°C)'),
    nsid: tr('Namespace ID', '命名空间 ID'),
  }
  const summary = new Set(['temperature', 'critical_warning', 'percentage_used', 'available_spare',
    'media_errors', 'power_cycles', 'power_on_hours'])
  return Object.entries(log).filter(([key, v]) => !summary.has(key) && v != null)
    .map(([key, value]) => [labels[key] ?? key.replaceAll('_', ' '), Array.isArray(value) ? value.join(' / ') : String(value)])
}

export function SmartDetails({ bsd, disk }: { bsd: string; disk?: SsdInfo }) {
  const [report, setReport] = useState<Report | null>(null)
  const [failed, setFailed] = useState(false)
  const available = !!disk
  useEffect(() => {
    setReport(null)
    setFailed(false)
    if (!available) return
    let cancelled = false
    const refresh = () => api.smart(bsd).then(data => {
      if (!cancelled) { setReport(data); setFailed(false) }
    }).catch(() => { if (!cancelled) setFailed(true) })
    refresh()
    const timer = setInterval(refresh, 60000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [bsd, available, disk?.serial, disk?.model])

  if (!disk) return <div className="hint">{tr(
    'No SMART data for this drive. Scanning may still be in progress. Some USB enclosures block SMART. To install smartctl, run brew install smartmontools.',
    '该盘暂无 SMART 数据。可能仍在扫描，或 USB 硬盘盒不支持透传。可通过 brew install smartmontools 安装 smartctl。',
  )}</div>

  const log = report?.nvme_smart_health_information_log
  const attributes = report?.ata_smart_attributes?.table ?? []
  const life = disk.life_pct ?? (disk.pct_used != null ? Math.max(0, 100 - disk.pct_used) : null)
  const percent = (n: number | null) => n == null ? null : n + '%'
  const bytes = report?.user_capacity?.bytes
  const stamp = report?.local_time?.time_t
  const cycles = report?.power_cycle_count ?? log?.power_cycles
  const warning = disk.critical_warning
  const fields: Field[] = [
    [tr('Model', '型号'), disk.model], [tr('Serial number', '序列号'), disk.serial],
    [tr('Firmware', '固件版本'), disk.fw], [tr('Protocol', '协议'), report?.device?.protocol],
    [tr('Interface version', '接口版本'), report?.nvme_version?.string ?? report?.sata_version?.string],
    [tr('Device type', '设备类型'), report?.device?.type],
    [tr('Form factor', '规格'), report?.form_factor?.name],
    [tr('Capacity (bytes)', '容量 (字节)'), bytes?.toLocaleString('en-US')],
    [tr('Logical block (bytes)', '逻辑块 (字节)'), report?.logical_block_size],
    [tr('Physical block (bytes)', '物理块 (字节)'), report?.physical_block_size],
    [tr('Rotation rate (rpm)', '转速 (rpm)'), report?.rotation_rate],
    [tr('Health', '健康'), percent(life), life != null && life <= 5],
    [tr('Life used', '寿命已用'), percent(disk.pct_used)],
    [tr('Temperature', '温度'), disk.temp_c != null ? disk.temp_c + ' °C' : null],
    [tr('Available spare', '可用备用空间'), percent(disk.available_spare)],
    [tr('Power-on hours', '通电小时数'), disk.poh],
    [tr('Power cycles', '通电次数'), cycles == null ? null : String(cycles)],
    [tr('Total read (TB)', '累计读取 (TB)'), disk.tb_read?.toFixed(3)],
    [tr('Total written (TB)', '累计写入 (TB)'), disk.tb_written?.toFixed(3)],
    [tr('Media errors', '介质错误'), disk.media_errors, !!disk.media_errors],
    [tr('Critical warning', '严重警告'), warning != null ? '0x' + warning.toString(16).padStart(2, '0') : null, !!warning],
    [tr('ATA errors', 'ATA 错误'), report?.ata_smart_error_log?.summary?.count],
    [tr('Last self-test', '最近自检'), report?.ata_smart_data?.self_test?.status?.string],
  ]
  return (
    <section className="smart-details">
      <div className="section-title">SMART · {bsd}
        <span style={{ color: disk.overall === 'FAILED' ? 'var(--red)' : disk.overall === 'PASSED' ? 'var(--green)' : undefined }}>
          {' '}{disk.overall || tr('Status unavailable', '状态未知')}
        </span>
        {stamp != null && <time>{new Date(stamp * 1000).toLocaleString(tr('en-US', 'zh-CN'))}</time>}
      </div>
      <Fields rows={fields} />
      {log && <>
        <div className="section-title">{tr('NVMe health log', 'NVMe 健康日志')}</div>
        <Fields rows={nvmeFields(log)} />
      </>}
      {attributes.length > 0 && <div className="smart-attributes">
        <div className="section-title">{tr('ATA SMART attributes', 'ATA SMART 属性')}</div>
        <table className="proc-table">
          <thead><tr>
            <th>ID</th><th>{tr('Attribute', '属性')}</th><th>{tr('Value', '当前值')}</th>
            <th>{tr('Worst', '最差值')}</th><th>{tr('Threshold', '阈值')}</th><th>{tr('Raw', '原始值')}</th>
            <th>{tr('Flags', '标志')}</th><th>{tr('Failure', '失败记录')}</th>
          </tr></thead>
          <tbody>{attributes.map(a => <tr key={a.id}>
            <td>{a.id}</td><td>{a.name}</td><td>{a.value ?? '—'}</td><td>{a.worst ?? '—'}</td>
            <td>{a.thresh ?? '—'}</td><td>{a.raw?.string ?? a.raw?.value ?? '—'}</td>
            <td>{a.flags?.string ?? '—'}</td><td>{a.when_failed ?? '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {failed && <div className="hint">{tr('Could not refresh the full report.', '无法刷新完整报告。')}</div>}
      {report && <details>
        <summary>{tr('Full device report (JSON)', '完整设备报告 (JSON)')}</summary>
        <pre>{JSON.stringify(report, null, 2)}</pre>
      </details>}
    </section>
  )
}
