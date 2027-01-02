fn main() {
    println!("cargo:rerun-if-changed=src/ffi/smart.c");
    cc::Build::new().file("src/ffi/smart.c").compile("vitals_smart");
    println!("cargo:rustc-link-lib=framework=IOKit");
    println!("cargo:rustc-link-lib=framework=CoreFoundation");
    println!("cargo:rustc-link-lib=framework=CoreGraphics");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-lib=framework=CoreWLAN");
    println!("cargo:rustc-link-lib=IOReport");
    println!("cargo:rerun-if-changed=build.rs");
}