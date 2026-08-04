use std::env;
use std::fs;
use serde_json::json;
use std::process;

fn run_stats(input_path: &str)
{
    let content = match fs::read_to_string(input_path) {
        Ok(text) => text,
        Err(err) => {
            eprintln!("读取文件失败: {input_path}");
            eprintln!("原因: {err}");
            process::exit(1);
        }
    };

    let bytes = content.len();
    let lines = content.lines().count();
    let is_empty = content.trim().is_empty();
    let first_line_preview = content.lines().next().unwrap_or("");

    let output = json!({
        "command": "stats",
        "file": input_path,
        "bytes": bytes,
        "lines": lines,
        "is_empty": is_empty,
        "first_line_preview": first_line_preview
    });

    println!("{}", output);
}



fn main() {
    let args: Vec<String> = env::args().collect();

    if args.len() < 3 {
        eprintln!("用法: agent-kb stats <input-file>");
        process::exit(1);
    }

    let command = &args[1];
    let input_path = &args[2];

    if command == "stats" {
        run_stats(input_path);
    } else {
        eprintln!("不支持的命令: {command}");
        eprintln!("目前只支持: stats");
        process::exit(1);
    }
}