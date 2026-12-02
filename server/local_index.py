import os, sys, time, sqlite3, subprocess, tempfile, shutil
from pathlib import Path

INDEX_DIR = Path(r"D:\JarvisHub\local_index")
FILES_TXT = INDEX_DIR / "files.txt"
DB_PATH = INDEX_DIR / "local_dwgtext.db"

DOTNET_EXE = r"D:\NAS_Search_Tools\tools\dotnet\dotnet.exe"
DWGTEXT_DLL = r"D:\NAS_Search_Tools\tools\dwgtext\bin\DwgText.dll"

ROOTS = [
    Path(os.path.expanduser(r"~\Desktop")),
]

ALLOWED_EXTS = {".dwg", ".dxf", ".pdf", ".xlsx", ".xls", ".pptx", ".docx", ".lsp"}
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "클로드세션_백업_20261022"}


def build_path_index():
    INDEX_DIR.mkdir(parents=True, exist_ok=True)
    rows = []
    dwg_paths = []
    for root in ROOTS:
        if not root.exists():
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
            for fn in filenames:
                ext = os.path.splitext(fn)[1].lower()
                if ext not in ALLOWED_EXTS:
                    continue
                full = os.path.join(dirpath, fn)
                try:
                    st = os.stat(full)
                    mtime = time.strftime("%Y-%m-%d %H:%M", time.localtime(st.st_mtime))
                    rows.append((st.st_mtime, f"{full}\t{st.st_size}\t{mtime}"))
                    if ext == ".dwg":
                        dwg_paths.append((st.st_size, full))
                except OSError:
                    pass
    rows.sort(key=lambda x: x[0], reverse=True)
    with open(FILES_TXT, "w", encoding="utf-8") as f:
        for _, line in rows:
            f.write(line + "\n")
    print(f"PATH_INDEX_DONE: {len(rows)} files ({len(dwg_paths)} DWG)")
    return dwg_paths


def init_db():
    conn = sqlite3.connect(str(DB_PATH))
    conn.execute("CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(path, body)")
    conn.execute("CREATE TABLE IF NOT EXISTS indexed(path TEXT PRIMARY KEY)")
    conn.commit()
    return conn


def build_dwg_text_db(dwg_paths, batch_size=50):
    if not os.path.exists(DOTNET_EXE) or not os.path.exists(DWGTEXT_DLL):
        print("DwgText tool missing; skipping text DB.")
        return
    conn = init_db()
    already = {r[0] for r in conn.execute("SELECT path FROM indexed")}
    # Group by parent directory so DwgText.dll processes each folder in one fast call
    by_dir = {}
    for sz, p in dwg_paths:
        if p in already:
            continue
        parent = os.path.dirname(p)
        by_dir.setdefault(parent, []).append((sz, p))
    print(f"DWG_TEXT_TODO: {sum(len(v) for v in by_dir.values())} files across {len(by_dir)} folders (already: {len(already)})", flush=True)
    if not by_dir:
        conn.close()
        return

    # Sort folders by newest file first (most recent Desktop work indexed immediately!)
    folders = sorted(by_dir.keys(), key=lambda d: max(os.path.getmtime(p) for _, p in by_dir[d]), reverse=True)
    total_added = 0
    for idx, folder in enumerate(folders, 1):
        files_in_dir = by_dir[folder]
        tmp_dir = tempfile.mkdtemp(prefix="jarvis_dwg_")
        try:
            inserts = []
            # Pass each DWG file in folder (for root Desktop) or folder itself if small
            for _, dwg in files_in_dir:
                out_dir = os.path.join(tmp_dir, "o")
                os.makedirs(out_dir, exist_ok=True)
                try:
                    subprocess.run(
                        [DOTNET_EXE, DWGTEXT_DLL, dwg, out_dir],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=30,
                        check=False,
                    )
                    stem = os.path.splitext(os.path.basename(dwg))[0] + ".txt"
                    txt_path = os.path.join(out_dir, stem)
                    if os.path.exists(txt_path):
                        body = Path(txt_path).read_text(encoding="utf-8", errors="ignore").strip()
                        if body and not body.startswith("ERR"):
                            inserts.append((dwg, body))
                        try:
                            os.remove(txt_path)
                        except OSError:
                            pass
                except Exception:
                    pass
            if inserts:
                conn.executemany("INSERT INTO fts(path, body) VALUES (?, ?)", inserts)
            conn.executemany("INSERT OR IGNORE INTO indexed(path) VALUES (?)", [(p,) for _, p in files_in_dir])
            conn.commit()
            total_added += len(inserts)
            if inserts or idx % 10 == 0:
                print(f"FOLDER {idx}/{len(folders)} ({os.path.basename(folder)}) -> +{len(inserts)} (total +{total_added})", flush=True)
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)
    conn.close()
    print(f"DWG_TEXT_DONE: +{total_added}", flush=True)


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "path"
    dwgs = build_path_index()
    if mode == "full":
        build_dwg_text_db(dwgs)
