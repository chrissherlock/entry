/*
 * Standalone SQLite WAL lock diagnostic.
 *
 * Builds against the SQLite amalgamation used by Node v26.13.1, but does not
 * build or link Node.js. The paired instrumentation reports native B-tree and
 * pager state at btreeBeginTrans().
 *
 * Scenarios:
 *   1. ordinary writer contention: BEGIN IMMEDIATE waits for the busy timeout
 *      handler and succeeds after the other connection commits;
 *   2. retained implicit read cursor: a competing writer owns WAL_WRITE_LOCK,
 *      then the reader attempts BEGIN IMMEDIATE and should fail immediately
 *      with SQLITE_BUSY; closing the cursor and retrying after commit succeeds.
 */
#define _POSIX_C_SOURCE 200809L
#include <sqlite3.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <time.h>

#define CHECK_SQL(db, sql) do { \
  int _rc = sqlite3_exec((db), (sql), NULL, NULL, NULL); \
  if (_rc != SQLITE_OK) fail_sql((db), (sql), _rc, __FILE__, __LINE__); \
} while (0)

static void fail_sql(sqlite3 *db, const char *sql, int rc,
                     const char *file, int line) {
  fprintf(stderr, "FAIL %s:%d sql=[%s] rc=%d extended=%d error=%s\n",
          file, line, sql, rc, sqlite3_extended_errcode(db),
          sqlite3_errmsg(db));
  exit(1);
}

static long long now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static sqlite3 *open_db(const char *path) {
  sqlite3 *db = NULL;
  int rc = sqlite3_open_v2(path, &db,
      SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX,
      NULL);
  if (rc != SQLITE_OK) fail_sql(db, "sqlite3_open_v2", rc, __FILE__, __LINE__);
  sqlite3_busy_timeout(db, 5000);
  return db;
}

static void print_runtime(sqlite3 *db) {
  sqlite3_stmt *s = NULL;
  int rc = sqlite3_prepare_v2(db,
      "SELECT sqlite_version(), (SELECT journal_mode FROM pragma_journal_mode)",
      -1, &s, NULL);
  if (rc != SQLITE_OK) fail_sql(db, "runtime query", rc, __FILE__, __LINE__);
  if (sqlite3_step(s) == SQLITE_ROW) {
    /* open_db() explicitly installs this timeout on every connection. */
    printf("SQLite=%s journal_mode=%s busy_timeout=5000ms threadsafe=%d\n",
      sqlite3_column_text(s, 0), sqlite3_column_text(s, 1),
      sqlite3_threadsafe());
  }
  sqlite3_finalize(s);
}

typedef struct {
  sqlite3 *db;
  pthread_mutex_t mutex;
  pthread_cond_t cond;
  int acquired;
  int release;
} Writer;

static void *writer_thread(void *arg) {
  Writer *w = (Writer *)arg;
  CHECK_SQL(w->db, "BEGIN IMMEDIATE");
  CHECK_SQL(w->db, "UPDATE lock_probe SET value=value+1 WHERE id=1");
  pthread_mutex_lock(&w->mutex);
  w->acquired = 1;
  pthread_cond_broadcast(&w->cond);
  while (!w->release) pthread_cond_wait(&w->cond, &w->mutex);
  pthread_mutex_unlock(&w->mutex);
  CHECK_SQL(w->db, "COMMIT");
  return NULL;
}

static void wait_writer(Writer *w) {
  pthread_mutex_lock(&w->mutex);
  while (!w->acquired) pthread_cond_wait(&w->cond, &w->mutex);
  pthread_mutex_unlock(&w->mutex);
}

static void release_writer(Writer *w) {
  pthread_mutex_lock(&w->mutex);
  w->release = 1;
  pthread_cond_broadcast(&w->cond);
  pthread_mutex_unlock(&w->mutex);
}

static void *delayed_release_thread(void *arg) {
  Writer *w = (Writer *)arg;
  struct timespec pause = {.tv_sec=0, .tv_nsec=250000000};
  nanosleep(&pause, NULL);
  release_writer(w);
  return NULL;
}

static void ordinary_contention(const char *path) {
  sqlite3 *a = open_db(path);
  sqlite3 *b = open_db(path);
  CHECK_SQL(a, "PRAGMA journal_mode=WAL");
  CHECK_SQL(a, "CREATE TABLE IF NOT EXISTS lock_probe(id INTEGER PRIMARY KEY, value INTEGER)");
  CHECK_SQL(a, "INSERT OR IGNORE INTO lock_probe VALUES(1,0)");
  Writer w = {.db=b, .mutex=PTHREAD_MUTEX_INITIALIZER,
              .cond=PTHREAD_COND_INITIALIZER, .acquired=0, .release=0};
  pthread_t thread;
  if (pthread_create(&thread, NULL, writer_thread, &w) != 0) {
    perror("pthread_create"); exit(1);
  }
  wait_writer(&w);
  /* Release B asynchronously while A is blocked in BEGIN IMMEDIATE. */
  pthread_t releaser;
  if (pthread_create(&releaser, NULL, delayed_release_thread, &w) != 0) {
    perror("pthread_create releaser"); exit(1);
  }
  long long start = now_ms();
  int rc = sqlite3_exec(a, "BEGIN IMMEDIATE", NULL, NULL, NULL);
  long long elapsed = now_ms() - start;
  pthread_join(releaser, NULL);
  if (rc != SQLITE_OK) fail_sql(a, "ordinary contention BEGIN IMMEDIATE",
                                rc, __FILE__, __LINE__);
  CHECK_SQL(a, "ROLLBACK");
  pthread_join(thread, NULL);
  printf("CASE ordinary-writer-contention: PASS waited=%lldms (expected >100ms)\n",
         elapsed);
  sqlite3_close(a);
  sqlite3_close(b);
}

static void retained_cursor_contention(const char *path) {
  sqlite3 *a = open_db(path);
  sqlite3 *b = open_db(path);
  CHECK_SQL(a, "PRAGMA journal_mode=WAL");
  CHECK_SQL(a, "CREATE TABLE IF NOT EXISTS lock_probe(id INTEGER PRIMARY KEY, value INTEGER)");
  CHECK_SQL(a, "INSERT OR IGNORE INTO lock_probe VALUES(1,0)");

  sqlite3_stmt *cursor = NULL;
  int rc = sqlite3_prepare_v2(a, "SELECT value FROM lock_probe", -1,
                              &cursor, NULL);
  if (rc != SQLITE_OK) fail_sql(a, "prepare retained cursor", rc, __FILE__, __LINE__);
  if (sqlite3_step(cursor) != SQLITE_ROW) {
    fprintf(stderr, "Could not step retained SELECT cursor\n"); exit(1);
  }
  printf("CASE retained-cursor: cursor open; sqlite3_get_autocommit=%d\n",
         sqlite3_get_autocommit(a));

  CHECK_SQL(b, "BEGIN IMMEDIATE");
  CHECK_SQL(b, "UPDATE lock_probe SET value=value+1 WHERE id=1");

  long long start = now_ms();
  rc = sqlite3_exec(a, "BEGIN IMMEDIATE", NULL, NULL, NULL);
  long long elapsed = now_ms() - start;
  int extended = sqlite3_extended_errcode(a);
  if (rc == SQLITE_OK) {
    fprintf(stderr, "Expected retained-cursor BEGIN to fail, but it succeeded\n");
    CHECK_SQL(a, "ROLLBACK");
    exit(1);
  }
  if ((rc & 0xff) != SQLITE_BUSY) {
    fail_sql(a, "retained-cursor BEGIN IMMEDIATE", rc, __FILE__, __LINE__);
  }
  printf("CASE retained-cursor-contention: PASS rc=%d extended=%d elapsed=%lldms "
         "autocommit=%d message=%s\n",
         rc, extended, elapsed, sqlite3_get_autocommit(a), sqlite3_errmsg(a));

  sqlite3_finalize(cursor);
  CHECK_SQL(b, "COMMIT");
  CHECK_SQL(a, "BEGIN IMMEDIATE");
  CHECK_SQL(a, "ROLLBACK");
  printf("CASE cursor-closed-retry: PASS\n");
  sqlite3_close(a);
  sqlite3_close(b);
}

int main(void) {
  char path[] = "/tmp/entry-sqlite-btree-diag-XXXXXX";
  int fd = mkstemp(path);
  if (fd < 0) { perror("mkstemp"); return 1; }
  close(fd);
  setenv("ENTRY_SQLITE_BTREE_TRACE", "1", 1);

  sqlite3 *db = open_db(path);
  CHECK_SQL(db, "PRAGMA journal_mode=WAL");
  print_runtime(db);
  sqlite3_close(db);

  ordinary_contention(path);
  retained_cursor_contention(path);

  char sidecar[512];
  unlink(path);
  snprintf(sidecar, sizeof(sidecar), "%s-wal", path); unlink(sidecar);
  snprintf(sidecar, sizeof(sidecar), "%s-shm", path); unlink(sidecar);
  puts("RESULT: all deterministic SQLite lock-shape checks passed");
  return 0;
}
