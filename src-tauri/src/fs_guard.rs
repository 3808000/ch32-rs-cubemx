//! 导出目录写盘守卫：相对路径校验、符号链接防护、独占创建与原子覆盖。
//! 仅依赖 std，可独立执行 `rustc --test src-tauri/src/fs_guard.rs` 运行单测。

use std::ffi::{OsStr, OsString};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 目录导出的单个写入项。
pub struct RootWrite<'a> {
    pub rel: &'a str,
    pub bytes: &'a [u8],
    pub create_new: bool,
}

/// 校验并规范化导出相对路径（拒绝绝对路径、空段、`.` 与 `..`）。
pub fn validate_rel_path(rel: &str) -> Result<PathBuf, String> {
    let normalized = rel.replace('\\', "/");
    if normalized.is_empty() {
        return Err("非法导出路径：路径为空".to_string());
    }
    let mut out = PathBuf::new();
    for segment in normalized.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(format!("非法导出路径：{rel}"));
        }
        let mut comps = Path::new(segment).components();
        match (comps.next(), comps.next()) {
            (Some(Component::Normal(name)), None) => out.push(name),
            _ => return Err(format!("非法导出路径：{rel}")),
        }
    }
    Ok(out)
}

/// 是否为受保护的用户入口 `src/main.rs`（含双核 `<core>/src/main.rs`，不含 `xtask/`）。
pub fn is_protected_user_main(rel: &str) -> bool {
    let p = rel.replace('\\', "/");
    !p.starts_with("xtask/") && (p == "src/main.rs" || p.ends_with("/src/main.rs"))
}

/// 校验导出根目录存在且为目录，返回规范化后的真实路径。
pub fn resolve_dir_root(root: &Path) -> Result<PathBuf, String> {
    let meta = fs::metadata(root).map_err(|e| format!("目录不存在：{}：{e}", root.display()))?;
    if !meta.is_dir() {
        return Err(format!("不是目录：{}", root.display()));
    }
    fs::canonicalize(root).map_err(|e| format!("解析目录失败：{}：{e}", root.display()))
}

/// 逐段检查相对路径，拒绝任何已存在的符号链接（防止穿透导出根目录）。
fn ensure_no_symlink_components(root: &Path, rel: &Path) -> Result<(), String> {
    let mut cur = root.to_path_buf();
    for component in rel.components() {
        let Component::Normal(name) = component else {
            return Err(format!("非法导出路径：{}", rel.display()));
        };
        cur.push(name);
        match fs::symlink_metadata(&cur) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(format!("拒绝符号链接路径：{}", rel.display()));
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => break,
            Err(e) => return Err(format!("检查路径 {} 失败：{e}", rel.display())),
        }
    }
    Ok(())
}

fn path_exists_no_follow(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("检查路径 {} 失败：{e}", path.display())),
    }
}

fn parent_or_dot(path: &Path) -> &Path {
    path.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

fn create_temp_file(parent: &Path, file_name: &OsStr) -> Result<(PathBuf, File), String> {
    for _ in 0..64 {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let mut name = OsString::from(".");
        name.push(file_name);
        name.push(format!(".tmp-{}-{seq}", std::process::id()));
        let path = parent.join(name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((path, file)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("创建临时文件失败：{}：{e}", path.display())),
        }
    }
    Err(format!("创建临时文件失败：{}", parent.display()))
}

/// 覆盖任意路径文件：拒绝符号链接目标，经同目录临时文件原子替换，失败不截断旧文件。
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let permissions = match fs::symlink_metadata(path) {
        Ok(meta) if !meta.is_file() || meta.permissions().readonly() => {
            return Err(format!("拒绝覆盖只读文件或非普通文件：{}", path.display()));
        }
        Ok(meta) => Some(meta.permissions()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("检查文件 {} 失败：{e}", path.display())),
    };
    let parent = parent_or_dot(path);
    fs::create_dir_all(parent).map_err(|e| format!("创建目录 {} 失败：{e}", parent.display()))?;
    let file_name = path
        .file_name()
        .ok_or_else(|| format!("非法文件路径：{}", path.display()))?;
    let (tmp, mut file) = create_temp_file(parent, file_name)?;
    let result = (|| {
        if let Some(permissions) = permissions {
            file.set_permissions(permissions)?;
        }
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if let Err(e) = result {
        drop(file);
        let _ = fs::remove_file(&tmp);
        return Err(format!("写入 {} 失败：{e}", path.display()));
    }
    drop(file);
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("写入 {} 失败：{e}", path.display()));
    }
    Ok(())
}

/// 独占创建文件（`create_new`）：目标已存在（含符号链接）时失败，不会触发已有内容。
pub fn create_new_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = parent_or_dot(path);
    fs::create_dir_all(parent).map_err(|e| format!("创建目录 {} 失败：{e}", parent.display()))?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| {
            if e.kind() == io::ErrorKind::AlreadyExists {
                format!("文件已存在：{}", path.display())
            } else {
                format!("创建 {} 失败：{e}", path.display())
            }
        })?;
    if let Err(e) = file.write_all(bytes) {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(format!("写入 {} 失败：{e}", path.display()));
    }
    Ok(())
}

/// 读取 UTF-8 文本：仅文件缺失时返回字符串 `NOT_FOUND`，其他错误保留详情。
pub fn read_text_file(path: &Path) -> Result<String, String> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Err("NOT_FOUND".to_string()),
        Err(e) => Err(format!("读取文件失败：{}：{e}", path.display())),
    }
}

/// 批量写入导出目录：先预检全部目标，再逐个独占创建或原子覆盖。
pub fn write_root_files(root: &Path, files: &[RootWrite<'_>]) -> Result<usize, String> {
    let root = resolve_dir_root(root)?;
    let mut targets = Vec::with_capacity(files.len());
    for entry in files {
        let rel = validate_rel_path(entry.rel)?;
        ensure_no_symlink_components(&root, &rel)?;
        let dest = root.join(&rel);
        if is_protected_user_main(entry.rel) && path_exists_no_follow(&dest)? {
            return Err(format!("拒绝覆盖用户入口：{}", entry.rel));
        }
        if entry.create_new && path_exists_no_follow(&dest)? {
            return Err(format!("文件已存在：{}", entry.rel));
        }
        targets.push((rel, dest));
    }
    let mut written = 0usize;
    for (entry, (rel, dest)) in files.iter().zip(targets.iter()) {
        let parent = dest
            .parent()
            .ok_or_else(|| format!("非法导出路径：{}", entry.rel))?;
        fs::create_dir_all(parent)
            .map_err(|e| format!("创建目录 {} 失败：{e}", parent.display()))?;
        // 创建父目录后再核对一次，避免期间出现符号链接
        ensure_no_symlink_components(&root, rel)?;
        if entry.create_new || is_protected_user_main(entry.rel) {
            create_new_file(dest, entry.bytes)?;
        } else {
            write_atomic(dest, entry.bytes)?;
        }
        written += 1;
    }
    Ok(written)
}

/// 删除导出目录内单个文件：缺失视为成功，其他失败一律上报。
pub fn remove_root_file(root: &Path, rel: &str) -> Result<(), String> {
    let root = resolve_dir_root(root)?;
    if is_protected_user_main(rel) {
        return Err(format!("拒绝删除用户入口：{rel}"));
    }
    let rel_path = validate_rel_path(rel)?;
    ensure_no_symlink_components(&root, &rel_path)?;
    let dest = root.join(&rel_path);
    match fs::symlink_metadata(&dest) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除 {rel} 失败：{e}")),
        Ok(meta) => {
            if meta.is_dir() {
                return Err(format!("删除 {rel} 失败：目标是目录"));
            }
            fs::remove_file(&dest).map_err(|e| format!("删除 {rel} 失败：{e}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let path =
                std::env::temp_dir().join(format!("fs-guard-{label}-{}-{seq}", std::process::id()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write_one(root: &Path, rel: &str, bytes: &[u8], create_new: bool) -> Result<usize, String> {
        write_root_files(
            root,
            &[RootWrite {
                rel,
                bytes,
                create_new,
            }],
        )
    }

    #[test]
    fn validates_relative_paths() {
        assert!(validate_rel_path("src/generated/mod.rs").is_ok());
        for bad in ["../x", "a/../../x", "/abs", "a//b", "a/./b", "a\\..\\b", ""] {
            assert!(validate_rel_path(bad).is_err(), "应拒绝 {bad:?}");
        }
    }

    #[test]
    fn detects_protected_user_main_but_not_xtask() {
        assert!(is_protected_user_main("src/main.rs"));
        assert!(is_protected_user_main("v3f/src/main.rs"));
        assert!(is_protected_user_main("core\\src\\main.rs"));
        assert!(!is_protected_user_main("xtask/src/main.rs"));
        assert!(!is_protected_user_main("xtask/sub/src/main.rs"));
        assert!(!is_protected_user_main("src/main.rs.bak"));
        assert!(!is_protected_user_main("src/foo/main.rs"));
    }

    #[test]
    fn writes_and_overwrites_root_files_without_temp_leftovers() {
        let dir = TempDir::new("write");
        assert_eq!(
            write_one(&dir.0, "src/generated/a.rs", b"one", false).unwrap(),
            1
        );
        assert_eq!(fs::read(dir.0.join("src/generated/a.rs")).unwrap(), b"one");
        assert_eq!(
            write_one(&dir.0, "src/generated/a.rs", b"two", false).unwrap(),
            1
        );
        assert_eq!(fs::read(dir.0.join("src/generated/a.rs")).unwrap(), b"two");
        let entries: Vec<_> = fs::read_dir(dir.0.join("src/generated"))
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(entries.len(), 1);
    }

    #[test]
    fn protects_existing_user_main_only() {
        let dir = TempDir::new("main");
        // 首次不存在时允许创建
        write_one(&dir.0, "src/main.rs", b"user1", false).unwrap();
        assert_eq!(fs::read(dir.0.join("src/main.rs")).unwrap(), b"user1");
        // 已存在时拒绝覆盖，且整批预检失败不写其它文件
        let err = write_root_files(
            &dir.0,
            &[
                RootWrite {
                    rel: "src/generated/new.rs",
                    bytes: b"new",
                    create_new: false,
                },
                RootWrite {
                    rel: "src/main.rs",
                    bytes: b"generated",
                    create_new: false,
                },
            ],
        )
        .unwrap_err();
        assert!(err.contains("src/main.rs"));
        assert_eq!(fs::read(dir.0.join("src/main.rs")).unwrap(), b"user1");
        assert!(!dir.0.join("src/generated/new.rs").exists());
        assert!(remove_root_file(&dir.0, "src/main.rs").is_err());
        assert!(dir.0.join("src/main.rs").exists());
        // xtask 是生成工具入口，允许覆盖
        write_one(&dir.0, "xtask/src/main.rs", b"tool1", false).unwrap();
        write_one(&dir.0, "xtask/src/main.rs", b"tool2", false).unwrap();
        assert_eq!(fs::read(dir.0.join("xtask/src/main.rs")).unwrap(), b"tool2");
        // 双核用户入口同样保护
        write_one(&dir.0, "v3f/src/main.rs", b"core", false).unwrap();
        assert!(write_one(&dir.0, "v3f/src/main.rs", b"bad", false).is_err());
        assert_eq!(fs::read(dir.0.join("v3f/src/main.rs")).unwrap(), b"core");
    }

    #[test]
    fn exclusive_create_refuses_existing_and_batch_fails_cleanly() {
        let dir = TempDir::new("exclusive");
        create_new_file(&dir.0.join("a.txt"), b"first").unwrap();
        assert!(create_new_file(&dir.0.join("a.txt"), b"second").is_err());
        assert_eq!(fs::read(dir.0.join("a.txt")).unwrap(), b"first");
        // 同批预检发现已存在时不写任何文件
        let err = write_root_files(
            &dir.0,
            &[
                RootWrite {
                    rel: "new.txt",
                    bytes: b"ok",
                    create_new: true,
                },
                RootWrite {
                    rel: "a.txt",
                    bytes: b"bad",
                    create_new: true,
                },
            ],
        )
        .unwrap_err();
        assert!(err.contains("a.txt"));
        assert!(!dir.0.join("new.txt").exists());
        assert_eq!(fs::read(dir.0.join("a.txt")).unwrap(), b"first");
        write_one(&dir.0, "new.txt", b"ok", true).unwrap();
        assert_eq!(fs::read(dir.0.join("new.txt")).unwrap(), b"ok");
    }

    #[test]
    fn rejects_traversal_paths() {
        let outer = TempDir::new("traversal");
        let root = outer.0.join("root");
        fs::create_dir_all(&root).unwrap();
        for bad in ["../escape.txt", "a/../../escape.txt", "/tmp/x", "a//b", ""] {
            assert!(write_one(&root, bad, b"x", false).is_err());
        }
        assert!(!outer.0.join("escape.txt").exists());
    }

    #[test]
    fn read_text_reports_not_found_only_when_missing() {
        let dir = TempDir::new("read");
        assert_eq!(
            read_text_file(&dir.0.join("missing.json")).unwrap_err(),
            "NOT_FOUND"
        );
        fs::write(dir.0.join("ok.json"), "你好").unwrap();
        assert_eq!(read_text_file(&dir.0.join("ok.json")).unwrap(), "你好");
        // 目录不是“缺失”，必须保留真实错误而非 NOT_FOUND
        let err = read_text_file(&dir.0).unwrap_err();
        assert_ne!(err, "NOT_FOUND");
    }

    #[test]
    fn remove_reports_failures_and_ignores_missing() {
        let dir = TempDir::new("remove");
        assert!(remove_root_file(&dir.0, "gone.txt").is_ok());
        write_one(&dir.0, "a.txt", b"a", false).unwrap();
        remove_root_file(&dir.0, "a.txt").unwrap();
        assert!(!dir.0.join("a.txt").exists());
        fs::create_dir_all(dir.0.join("sub")).unwrap();
        let err = remove_root_file(&dir.0, "sub").unwrap_err();
        assert!(err.contains("删除"));
    }

    #[test]
    fn refuses_to_overwrite_directory_target() {
        let dir = TempDir::new("dir-target");
        fs::create_dir_all(dir.0.join("target")).unwrap();
        assert!(write_atomic(&dir.0.join("target"), b"x").is_err());
        assert!(dir.0.join("target").is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn blocks_symlink_escape_for_write_and_remove() {
        use std::os::unix::fs::symlink;

        let dir = TempDir::new("symlink");
        let outside = TempDir::new("outside");
        fs::write(outside.0.join("target.txt"), b"safe").unwrap();

        // 目标本身是符号链接：写入与独占创建都拒绝，外部目标不变
        symlink(outside.0.join("target.txt"), dir.0.join("link.txt")).unwrap();
        let err = write_one(&dir.0, "link.txt", b"pwn", false).unwrap_err();
        assert!(err.contains("符号链接"));
        assert_eq!(fs::read(outside.0.join("target.txt")).unwrap(), b"safe");
        assert!(create_new_file(&dir.0.join("link.txt"), b"pwn").is_err());
        assert_eq!(fs::read(outside.0.join("target.txt")).unwrap(), b"safe");

        // 父目录是符号链接：写入拒绝，不穿透
        symlink(&outside.0, dir.0.join("src")).unwrap();
        let err = write_one(&dir.0, "src/generated/x.rs", b"pwn", false).unwrap_err();
        assert!(err.contains("符号链接"));
        assert!(!outside.0.join("generated/x.rs").exists());

        // 删除穿过父目录符号链接同样拒绝，外部文件保留
        let err = remove_root_file(&dir.0, "src/target.txt").unwrap_err();
        assert!(err.contains("符号链接"));
        assert_eq!(fs::read(outside.0.join("target.txt")).unwrap(), b"safe");

        // 删除符号链接本身也拒绝
        let err = remove_root_file(&dir.0, "link.txt").unwrap_err();
        assert!(err.contains("符号链接"));
        assert!(fs::symlink_metadata(dir.0.join("link.txt")).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_preserves_mode_and_refuses_read_only_files() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("mode");
        let path = dir.0.join("private.json");
        fs::write(&path, b"old").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        write_atomic(&path, b"saved").unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        fs::set_permissions(&path, fs::Permissions::from_mode(0o400)).unwrap();
        assert!(write_atomic(&path, b"bad").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"saved");
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_keeps_old_file_when_write_cannot_start() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new("atomic");
        let file = dir.0.join("keep.txt");
        fs::write(&file, b"old").unwrap();
        let mut perms = fs::metadata(&dir.0).unwrap().permissions();
        perms.set_mode(0o555);
        fs::set_permissions(&dir.0, perms).unwrap();
        let result = write_atomic(&file, b"new");
        // 恢复权限，保证 root 用户场景也能继续断言与清理
        let mut perms = fs::metadata(&dir.0).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&dir.0, perms).unwrap();
        if result.is_err() {
            assert_eq!(fs::read(&file).unwrap(), b"old");
        } else {
            // root 用户会忽略权限位，此时内容应为完整的新值
            assert_eq!(fs::read(&file).unwrap(), b"new");
        }
    }
}
