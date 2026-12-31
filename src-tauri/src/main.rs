#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    if std::env::args().skip(1).any(|arg| arg == "--mcp") {
        std::process::exit(sendp_lib::mcp::run_stdio());
    }
    sendp_lib::run()
}
