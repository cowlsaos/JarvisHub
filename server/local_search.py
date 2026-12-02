import sys, sqlite3
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

INDEX_DIR = Path(r"D:\JarvisHub\local_index")
FILES_TXT = INDEX_DIR / "files.txt"
DB_PATH = INDEX_DIR / "local_dwgtext.db"


def search_path(query: str, limit: int = 40):
    if not FILES_TXT.exists():
        print("로컬 PC 도면 색인이 아직 생성되지 않았습니다.")
        return
    terms = [t.lower() for t in query.strip().split() if t.strip()]
    if not terms:
        print("검색어를 입력해 주세요.")
        return
    hits = []
    with open(FILES_TXT, "r", encoding="utf-8", errors="ignore") as f:
        for line in f:
            parts = line.rstrip("\r\n").split("\t")
            if not parts:
                continue
            p = parts[0]
            low = p.lower()
            if all(t in low for t in terms):
                mtime = parts[2] if len(parts) > 2 else ""
                hits.append((p, mtime))
                if len(hits) >= limit:
                    break
    if not hits:
        print(f"내 PC(바탕화면) 경로 검색 결과 없음: {query}")
        return
    print(f"### 💻 내 PC 도면 검색 결과 ({len(hits)}건, 최신순)\n")
    for p, mt in hits:
        print(f"- {p}" + (f" ({mt})" if mt else ""))


def search_text(query: str, limit: int = 30):
    if not DB_PATH.exists():
        print("내 PC DWG 글자 DB가 아직 생성 중입니다. 잠시 후 다시 시도하거나 '내 PC 경로' 검색을 사용해 주세요.")
        return
    q = query.strip()
    if not q:
        print("검색어를 입력해 주세요.")
        return
    conn = sqlite3.connect(str(DB_PATH))
    try:
        fts_q = " ".join(f'"{t}"' for t in q.split() if t)
        rows = conn.execute(
            "SELECT path, snippet(fts, 1, '[', ']', '...', 12) FROM fts WHERE fts MATCH ? LIMIT ?",
            (fts_q, limit),
        ).fetchall()
    except Exception as e:
        print(f"검색 오류: {e}")
        return
    finally:
        conn.close()
    if not rows:
        print(f"내 PC DWG 글자 DB 검색 결과 없음: {query}")
        return
    print(f"### 💻 내 PC DWG 글자 DB 검색 결과 ({len(rows)}건)\n")
    for p, snip in rows:
        clean_snip = " ".join((snip or "").split())
        print(f"- {p}\n  - `{clean_snip}`")


def show_info():
    path_cnt = sum(1 for _ in open(FILES_TXT, "r", encoding="utf-8", errors="ignore")) if FILES_TXT.exists() else 0
    db_cnt = 0
    if DB_PATH.exists():
        conn = sqlite3.connect(str(DB_PATH))
        try:
            db_cnt = conn.execute("SELECT COUNT(*) FROM fts").fetchone()[0]
        except Exception:
            pass
        conn.close()
    print(f"내 PC 경로 색인: {path_cnt}건 / DWG 글자 DB: {db_cnt}건")


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "info"
    q = " ".join(sys.argv[2:]) if len(sys.argv) > 2 else ""
    if mode == "path":
        search_path(q)
    elif mode == "text":
        search_text(q)
    else:
        show_info()
