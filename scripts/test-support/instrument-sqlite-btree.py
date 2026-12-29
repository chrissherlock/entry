#!/usr/bin/env python3
"""Instrument SQLite 3.54.1's native B-tree begin boundary for the C harness."""
from pathlib import Path
import sys

path = Path(sys.argv[1])
source = path.read_text()
source = "#include <stdio.h>\\n#include <stdlib.h>\\n#include <unistd.h>\\n" + source
marker = "[ENTRY_SQLITE_BTREE]"
if marker in source:
    raise SystemExit(f"Already instrumented: {path}")

start = source.index("static SQLITE_NOINLINE int btreeBeginTrans(")
end = source.index("\nSQLITE_PRIVATE int sqlite3BtreeBeginTrans", start)
body = source[start:end]

needle = """  sqlite3BtreeEnter(p);
  btreeIntegrity(p);
"""
replacement = """  sqlite3BtreeEnter(p);
  btreeIntegrity(p);

  if( getenv("ENTRY_SQLITE_BTREE_TRACE")!=0 ){
    fprintf(stderr,
      "[ENTRY_SQLITE_BTREE] phase=begin pid=%ld db=%p btree=%p btshared=%p "
      "file=%s wrflag=%d btree_trans=%u shared_trans=%u pager_state=%u "
      "pager_lock=%u wal=%d page1=%d ntrans=%d\\n",
      (long)getpid(), (void*)p->db, (void*)p, (void*)pBt,
      pPager->zFilename ? pPager->zFilename : "(null)", wrflag,
      (unsigned)p->inTrans, (unsigned)pBt->inTransaction,
      (unsigned)pPager->eState, (unsigned)pPager->eLock,
      pPager->pWal!=0, pBt->pPage1!=0, pBt->nTransaction);
    fflush(stderr);
  }
"""
if body.count(needle) != 1:
    raise SystemExit(f"Expected one btreeBeginTrans entry; found {body.count(needle)}")
body = body.replace(needle, replacement, 1)

needle = """    if( rc!=SQLITE_OK ){
      (void)sqlite3PagerWalWriteLock(pPager, 0);
"""
replacement = """    if( getenv("ENTRY_SQLITE_BTREE_TRACE")!=0 && rc!=SQLITE_OK ){
      fprintf(stderr,
        "[ENTRY_SQLITE_BTREE] phase=begin-failed pid=%ld db=%p btree=%p "
        "btshared=%p file=%s wrflag=%d rc=%d extended=%d btree_trans=%u "
        "shared_trans=%u busy_handler_eligible=%d pager_state=%u "
        "pager_lock=%u wal=%d page1=%d ntrans=%d\\n",
        (long)getpid(), (void*)p->db, (void*)p, (void*)pBt,
        pPager->zFilename ? pPager->zFilename : "(null)", wrflag, rc,
        sqlite3_extended_errcode(p->db), (unsigned)p->inTrans,
        (unsigned)pBt->inTransaction, pBt->inTransaction==TRANS_NONE,
        (unsigned)pPager->eState, (unsigned)pPager->eLock,
        pPager->pWal!=0, pBt->pPage1!=0, pBt->nTransaction);
      fflush(stderr);
    }

    if( rc!=SQLITE_OK ){
      (void)sqlite3PagerWalWriteLock(pPager, 0);
"""
if body.count(needle) != 1:
    raise SystemExit(f"Expected one btreeBeginTrans failure boundary; found {body.count(needle)}")
body = body.replace(needle, replacement, 1)
path.write_text(source[:start] + body + source[end:])
print(f"Instrumented {path}")
