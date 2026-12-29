use serde::Serialize;
use std::io::{Cursor, Read};

const MAX_ARCHIVE: usize = 64 * 1024 * 1024;
const MAX_ENTRY: u64 = 64 * 1024 * 1024;
const MAX_TOTAL: usize = 64 * 1024 * 1024;
const MAX_FILES: usize = 1000;

#[derive(Serialize)]
pub struct NifiEntry {
    name: String,
    bytes: Vec<u8>,
    error: Option<String>,
}

// Read in memory only: archive paths are provenance, never filesystem targets.
fn read_archive(bytes: Vec<u8>) -> Result<Vec<NifiEntry>, String> {
    if bytes.is_empty() || bytes.len() > MAX_ARCHIVE {
        return Err("ZIP 文件须为 1 字节至 64 MiB".into());
    }
    let data: std::sync::Arc<[u8]> = bytes.into();
    let mut zip =
        zip::ZipArchive::new(Cursor::new(data)).map_err(|e| format!("ZIP 无法读取：{e}"))?;
    if zip.len() > MAX_FILES * 2 {
        return Err("ZIP 条目过多，最多 2000 个条目、1000 个文件".into());
    }
    let names: Vec<String> = zip.file_names().map(str::to_string).collect();
    let mut jobs = vec![];
    let mut declared_total = 0u64;
    for (index, name) in names.into_iter().enumerate() {
        if name.ends_with('/')
            || name.starts_with("__MACOSX/")
            || name
                .split('/')
                .any(|part| part == ".DS_Store" || part.starts_with("._"))
        {
            continue;
        }
        if jobs.len() >= MAX_FILES {
            return Err("ZIP 最多包含 1000 个原始文件".into());
        }
        if let Ok(entry) = zip.by_index_raw(index) {
            if entry.size() <= MAX_ENTRY {
                declared_total += entry.size();
            }
        }
        if declared_total > MAX_TOTAL as u64 {
            return Err("ZIP 解压后总大小超过 64 MiB，请拆分压缩包".into());
        }
        jobs.push((index, name));
    }
    if jobs.is_empty() {
        return Err("ZIP 中没有可解析的文件".into());
    }
    let next = std::sync::atomic::AtomicUsize::new(0);
    let parallelism = std::thread::available_parallelism()
        .map_or(4, usize::from)
        .clamp(2, 8)
        .min(jobs.len());
    // Every worker has an independent cursor over the same immutable archive bytes.
    let mut indexed = std::thread::scope(|scope| -> Result<Vec<(usize, NifiEntry)>, String> {
        let mut handles = vec![];
        for _ in 0..parallelism {
            let mut reader = zip.clone();
            let jobs = &jobs;
            let next = &next;
            handles.push(scope.spawn(move || {
                let mut results = vec![];
                loop {
                    let job = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some((index, name)) = jobs.get(job) else {
                        break;
                    };
                    let mut item = NifiEntry {
                        name: name.clone(),
                        bytes: vec![],
                        error: None,
                    };
                    match reader.by_index(*index) {
                        Err(error) => item.error = Some(format!("ZIP 条目无法读取：{error}")),
                        Ok(mut entry) => {
                            if entry.size() > MAX_ENTRY {
                                item.error = Some("文件解压后超过 64 MiB，未读取".into());
                            } else {
                                match Read::by_ref(&mut entry)
                                    .take(MAX_ENTRY + 1)
                                    .read_to_end(&mut item.bytes)
                                {
                                    Ok(_) if item.bytes.len() as u64 > MAX_ENTRY => {
                                        item.bytes.clear();
                                        item.error = Some("文件解压后超过 64 MiB".into());
                                    }
                                    Ok(_) => (),
                                    Err(error) => {
                                        item.bytes.clear();
                                        item.error = Some(format!("解压失败：{error}"));
                                    }
                                }
                            }
                        }
                    }
                    results.push((job, item));
                }
                results
            }));
        }
        let mut results = vec![];
        for handle in handles {
            results.extend(
                handle
                    .join()
                    .map_err(|_| "ZIP 并行解压任务异常".to_string())?,
            );
        }
        Ok(results)
    })?;
    indexed.sort_by_key(|(index, _)| *index);
    let result: Vec<NifiEntry> = indexed.into_iter().map(|(_, entry)| entry).collect();
    if result.iter().map(|entry| entry.bytes.len()).sum::<usize>() > MAX_TOTAL {
        return Err("ZIP 解压后总大小超过 64 MiB".into());
    }

    Ok(result)
}

#[tauri::command]
pub async fn import_nifi_zip(bytes: Vec<u8>) -> Result<Vec<NifiEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || read_archive(bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn archive(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            zip.start_file(
                *name,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }
    #[test]
    fn retains_file_paths_and_duplicate_names_without_extracting_to_disk() {
        let data = archive(&[
            ("day/a", &[0xaa, 0xab]),
            ("other/a", &[0xbb]),
            ("../raw", &[1]),
            ("__MACOSX/._a", &[0]),
            (".DS_Store", &[0]),
        ]);
        let entries = read_archive(data).unwrap();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].name, "day/a");
        assert_eq!(entries[1].bytes, vec![0xbb]);
        assert_eq!(entries[2].name, "../raw");
    }
    #[test]
    fn rejects_invalid_and_empty_archives() {
        assert!(read_archive(vec![1, 2, 3]).is_err());
        assert!(read_archive(archive(&[])).is_err());
    }
    #[test]
    fn oversized_member_does_not_prevent_reading_other_files() {
        let huge = vec![0; MAX_ENTRY as usize + 1];
        let entries = read_archive(archive(&[("huge", &huge), ("good", &[1, 2])])).unwrap();
        assert!(entries[0].error.is_some());
        assert!(entries[0].bytes.is_empty());
        assert_eq!(entries[1].bytes, vec![1, 2]);
    }
}
