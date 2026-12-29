/*
 * Linux-only diagnostic interposer for SQLite WAL shared-memory locks.
 *
 * Records fcntl lock requests against *-shm files. On a failed F_SETLK,
 * immediately asks the kernel F_GETLK for the conflicting POSIX lock owner.
 * It does not change the lock request or SQLite result.
 *
 * Enable with:
 *   ENTRY_SQLITE_FCNTL_LOG=/path/to/locks.log
 *   LD_PRELOAD=/path/to/libsqlite-fcntl-trace.so
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

static int is_lock_command(int cmd) {
  return cmd == F_SETLK || cmd == F_SETLKW || cmd == F_GETLK
#ifdef F_OFD_SETLK
      || cmd == F_OFD_SETLK || cmd == F_OFD_SETLKW || cmd == F_OFD_GETLK
#endif
      ;
}

static const char *lock_type(short type) {
  switch (type) {
    case F_RDLCK: return "RDLCK";
    case F_WRLCK: return "WRLCK";
    case F_UNLCK: return "UNLCK";
    default: return "UNKNOWN";
  }
}

static const char *command_name(int cmd) {
  if (cmd == F_SETLK) return "F_SETLK";
  if (cmd == F_SETLKW) return "F_SETLKW";
  if (cmd == F_GETLK) return "F_GETLK";
#ifdef F_OFD_SETLK
  if (cmd == F_OFD_SETLK) return "F_OFD_SETLK";
  if (cmd == F_OFD_SETLKW) return "F_OFD_SETLKW";
  if (cmd == F_OFD_GETLK) return "F_OFD_GETLK";
#endif
  return "fcntl";
}

static _Thread_local int pending_lock_sleep = 0;
static _Thread_local char pending_lock_path[1024];

static void write_sleep_trace(const struct timespec *requested,
                              int rc, int saved_errno) {
  const char *log_path = getenv("ENTRY_SQLITE_FCNTL_LOG");
  if (!log_path || !*log_path || !pending_lock_sleep || !requested) return;
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  long long mono_ns = (long long)ts.tv_sec * 1000000000LL + ts.tv_nsec;
  char line[2048];
  int n = snprintf(line, sizeof(line),
      "kind=nanosleep mono_ns=%lld pid=%ld tid=%ld path=%s "
      "requested_sec=%lld requested_nsec=%lld rc=%d errno=%d\\n",
      mono_ns, (long)getpid(), (long)syscall(SYS_gettid), pending_lock_path,
      (long long)requested->tv_sec, (long long)requested->tv_nsec,
      rc, saved_errno);
  if (n <= 0) return;
  size_t length = (size_t)n < sizeof(line) ? (size_t)n : sizeof(line) - 1;
  int log_fd = (int)syscall(SYS_openat, AT_FDCWD, log_path,
      O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0600);
  if (log_fd < 0) return;
  (void)syscall(SYS_write, log_fd, line, length);
  (void)syscall(SYS_close, log_fd);
}

int nanosleep(const struct timespec *requested, struct timespec *remaining) {
  int rc = (int)syscall(SYS_nanosleep, requested, remaining);
  int saved_errno = errno;
  write_sleep_trace(requested, rc, saved_errno);
  errno = saved_errno;
  return rc;
}

static void write_trace(int fd, int cmd, const struct flock *requested,
                        int rc, int saved_errno,
                        const struct flock *conflict) {
  const char *log_path = getenv("ENTRY_SQLITE_FCNTL_LOG");
  if (!log_path || !*log_path || !requested) return;

  char proc_path[64];
  char db_path[1024] = "(unknown)";
  snprintf(proc_path, sizeof(proc_path), "/proc/self/fd/%d", fd);
  ssize_t path_len = readlink(proc_path, db_path, sizeof(db_path) - 1);
  if (path_len < 0) return;
  db_path[path_len] = '\0';
  /* Trace all WAL shared-memory lock bytes only for the selected database
   * family. This exposes reader/checkpointer locks alongside WAL_WRITE_LOCK. */
  if (!strstr(db_path, "-shm")) return;
  const char *path_filter = getenv("ENTRY_SQLITE_FCNTL_PATH_FILTER");
  if (path_filter && *path_filter && !strstr(db_path, path_filter)) return;
  if (requested->l_whence != SEEK_SET) return;

  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  long long mono_ns = (long long)ts.tv_sec * 1000000000LL + ts.tv_nsec;

  char line[3072];
  int n = snprintf(line, sizeof(line),
      "mono_ns=%lld pid=%ld tid=%ld fd=%d path=%s cmd=%s "
      "type=%s start=%lld len=%lld whence=%d rc=%d errno=%d "
      "conflict_type=%s conflict_pid=%ld conflict_start=%lld conflict_len=%lld\n",
      mono_ns, (long)getpid(), (long)syscall(SYS_gettid), fd, db_path,
      command_name(cmd), lock_type(requested->l_type),
      (long long)requested->l_start, (long long)requested->l_len,
      requested->l_whence, rc, saved_errno,
      conflict ? lock_type(conflict->l_type) : "UNKNOWN",
      conflict ? (long)conflict->l_pid : -2L,
      conflict ? (long long)conflict->l_start : -1LL,
      conflict ? (long long)conflict->l_len : -1LL);
  if (n <= 0) return;
  size_t length = (size_t)n < sizeof(line) ? (size_t)n : sizeof(line) - 1;

  if (rc < 0 && requested->l_type == F_WRLCK) {
    pending_lock_sleep = 1;
    snprintf(pending_lock_path, sizeof(pending_lock_path), "%s", db_path);
  } else if (rc == 0 && requested->l_type == F_WRLCK &&
             pending_lock_sleep && strcmp(pending_lock_path, db_path) == 0) {
    pending_lock_sleep = 0;
    pending_lock_path[0] = '\\0';
  }

  int log_fd = (int)syscall(SYS_openat, AT_FDCWD, log_path,
      O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0600);
  if (log_fd < 0) return;
  (void)syscall(SYS_write, log_fd, line, length);
  (void)syscall(SYS_close, log_fd);
}

static int traced_fcntl(int fd, int cmd, va_list ap) {
  struct flock *request = NULL;
  unsigned long arg = 0;

  if (is_lock_command(cmd)) {
    request = va_arg(ap, struct flock *);
    arg = (unsigned long)request;
#ifdef F_GETOWN_EX
  } else if (cmd == F_GETOWN_EX || cmd == F_SETOWN_EX) {
    arg = (unsigned long)va_arg(ap, void *);
#endif
#ifdef F_GET_RW_HINT
  } else if (cmd == F_GET_RW_HINT || cmd == F_SET_RW_HINT
#ifdef F_GET_FILE_RW_HINT
      || cmd == F_GET_FILE_RW_HINT || cmd == F_SET_FILE_RW_HINT
#endif
      ) {
    arg = (unsigned long)va_arg(ap, void *);
#endif
  } else if (cmd == F_GETFD || cmd == F_GETFL || cmd == F_GETOWN
#ifdef F_GETSIG
      || cmd == F_GETSIG
#endif
#ifdef F_GETLEASE
      || cmd == F_GETLEASE
#endif
#ifdef F_GETPIPE_SZ
      || cmd == F_GETPIPE_SZ
#endif
#ifdef F_GET_SEALS
      || cmd == F_GET_SEALS
#endif
      ) {
    arg = 0;
  } else {
    /* The remaining Linux fcntl commands take an integer argument. */
    arg = (unsigned long)va_arg(ap, int);
  }

  int rc = (int)syscall(SYS_fcntl, fd, cmd, arg);
  int saved_errno = errno;

  if (request && (cmd == F_SETLK || cmd == F_SETLKW
#ifdef F_OFD_SETLK
      || cmd == F_OFD_SETLK || cmd == F_OFD_SETLKW
#endif
      )) {
    struct flock conflict = *request;
    struct flock *conflict_ptr = NULL;
    if (rc < 0) {
      if (syscall(SYS_fcntl, fd,
#ifdef F_OFD_GETLK
          (cmd == F_OFD_SETLK || cmd == F_OFD_SETLKW) ? F_OFD_GETLK :
#endif
          F_GETLK, (unsigned long)&conflict) == 0) {
        conflict_ptr = &conflict;
      }
    }
    write_trace(fd, cmd, request, rc, saved_errno, conflict_ptr);
  }

  errno = saved_errno;
  return rc;
}

int fcntl(int fd, int cmd, ...) {
  va_list ap;
  va_start(ap, cmd);
  int rc = traced_fcntl(fd, cmd, ap);
  va_end(ap);
  return rc;
}

int fcntl64(int fd, int cmd, ...) {
  va_list ap;
  va_start(ap, cmd);
  int rc = traced_fcntl(fd, cmd, ap);
  va_end(ap);
  return rc;
}
