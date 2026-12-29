#!/usr/bin/env python3
"""Add temporary native SQLite B-tree state diagnostics to a Node.js source tree.

This is test-only instrumentation for the pinned Node.js v26.13.1 SQLite
amalgamation. It does not change transaction behaviour or result codes.
"""
from pathlib import Path
import sys

source_path = Path(sys.argv[1] if len(sys.argv) > 1 else "node-src/deps/sqlite/sqlite3.c")
source = source_path.read_text()

marker = "[ENTRY_SQLITE_BTREE]"
if marker in source:
    raise SystemExit(f"Refusing to instrument an already-patched source: {source_path}")

function_start = source.index("static SQLITE_NOINLINE int btreeBeginTrans(")
function_end = source.index("\nSQLITE_PRIVATE int sqlite3BtreeBeginTrans", function_start)
function_source = source[function_start:function_end]

entry_needle = """  sqlite3BtreeEnter(p);
  btreeIntegrity(p);
"""
entry_replacement = """  sqlite3BtreeEnter(p);
  btreeIntegrity(p);

  /*
  ** Entry diagnostic only: report native transaction state when a B-tree
  ** enters BEGIN with an existing read/write transaction. This state is not
  ** exposed by Node's DatabaseSync.isTransaction getter.
  */
  if( getenv("ENTRY_SQLITE_BTREE_TRACE")!=0
   && (p->inTrans!=TRANS_NONE || pBt->inTransaction!=TRANS_NONE)
  ){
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
if function_source.count(entry_needle) != 1:
    raise SystemExit(f"Expected exactly one B-tree entry point in btreeBeginTrans(); found {function_source.count(entry_needle)}")
function_source = function_source.replace(entry_needle, entry_replacement, 1)

failure_needle = """    if( rc!=SQLITE_OK ){
      (void)sqlite3PagerWalWriteLock(pPager, 0);
"""
failure_replacement = """    if( getenv("ENTRY_SQLITE_BTREE_TRACE")!=0 && rc!=SQLITE_OK ){
      fprintf(stderr,
        "[ENTRY_SQLITE_BTREE] phase=begin-failed pid=%ld db=%p btree=%p "
        "btshared=%p file=%s wrflag=%d rc=%d extended=%d btree_trans=%u "
        "shared_trans=%u busy_handler_eligible=%d pager_state=%u "
        "pager_lock=%u wal=%d page1=%d ntrans=%d\\n",
        (long)getpid(), (void*)p->db, (void*)p, (void*)pBt,
        pPager->zFilename ? pPager->zFilename : "(null)", wrflag, rc,
        sqlite3_extended_errcode(p->db), (unsigned)p->inTrans,
        (unsigned)pBt->inTransaction,
        pBt->inTransaction==TRANS_NONE,
        (unsigned)pPager->eState, (unsigned)pPager->eLock,
        pPager->pWal!=0, pBt->pPage1!=0, pBt->nTransaction);
      fflush(stderr);
    }

    if( rc!=SQLITE_OK ){
      (void)sqlite3PagerWalWriteLock(pPager, 0);
"""
if function_source.count(failure_needle) != 1:
    raise SystemExit(f"Expected exactly one B-tree failure boundary in btreeBeginTrans(); found {function_source.count(failure_needle)}")
function_source = function_source.replace(failure_needle, failure_replacement, 1)

source = source[:function_start] + function_source + source[function_end:]
source_path.write_text(source)
print(f"Instrumented {source_path}")
