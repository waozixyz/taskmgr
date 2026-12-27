#define _GNU_SOURCE
#include "services.h"
#include "zx/heap.h"

#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <glib.h>
#include <limits.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define PROCESS_LIMIT 32768
#define PROPERTY_WORDS 16384
#define GPU_HELPER "ZIRAN_TASKMGR_GPU_HELPER"
#define GPU_DEVICES 16
#define GPU_SHARES 256
#define GPU_SAMPLES 1024
#define GPU_IDLE_TICKS 10
#define GPU_LINE 64
#define DRM_ENGINES 16
#define DRM_COUNTERS 1024
#define DRM_CLIENTS 512
#define WINDOW_LIMIT 1024

extern char **environ;

typedef unsigned long long Count;

typedef struct {
  int pid, parent, threads;
  Count ticks, start, memory;
  char name[256];
} Process;

typedef struct {
  Count total, active, kernel;
} Cpu;

typedef struct {
  unsigned domain, bus, slot;
  long long busy, used, total;
} GpuDevice;

typedef struct {
  GpuDevice devices[GPU_DEVICES];
  int pids[GPU_SHARES], percent[GPU_SHARES];
  int device_count, share_count;
} GpuReadings;

typedef struct {
  pid_t pid;
  int fd, unavailable, ready, overflow;
  size_t line_length;
  char line[GPU_LINE];
  GpuReadings staging, current;
} GpuHelper;

typedef struct {
  Count client, device, engine, busy, total;
  int live;
} DrmCounter;

typedef struct {
  Count client, device;
  Count engines[DRM_ENGINES], busy[DRM_ENGINES], total[DRM_ENGINES],
      capacity[DRM_ENGINES];
  int count, has_client;
} DrmClient;

typedef struct {
  DrmCounter counters[DRM_COUNTERS];
  Count seen_clients[DRM_CLIENTS], seen_devices[DRM_CLIENTS];
  int counter_count, seen_count, found;
  long long previous_ms;
} Drm;

typedef struct {
  Process *previous;
  size_t count;
  Cpu cpu;
  long hz, cpus, page_kib;
  Display *display;
  GpuHelper gpu;
  Drm drm;
  int window_pids[WINDOW_LIMIT];
  int window_count;
} Monitor;

static int read_process(int pid, long page_kib, Process *process) {
  char path[48], line[4096];
  snprintf(path, sizeof path, "/proc/%d/stat", pid);
  FILE *file = fopen(path, "r");
  if (!file) {
    return 0;
  }
  size_t size = fread(line, 1, sizeof line - 1, file);
  fclose(file);
  line[size] = '\0';
  char *begin = strchr(line, '('), *end = strrchr(line, ')');
  if (!begin || !end || end <= begin || end[1] != ' ') {
    return 0;
  }
  long long fields[21];
  char *value = end + 2;
  for (int field = 3; field <= 24; ++field) {
    char *next = strchr(value, ' ');
    if (field < 24 && !next) {
      return 0;
    }
    if (field != 3) {
      fields[field - 4] = strtoll(value, NULL, 10);
    }
    if (next) {
      value = next + 1;
    }
  }
  *process = (Process){.pid = pid,
                       .parent = (int)fields[0],
                       .threads = (int)fields[16],
                       .ticks = (Count)fields[10] + (Count)fields[11],
                       .start = (Count)fields[18],
                       .memory = fields[20] > 0 ? (Count)fields[20] * page_kib : 0};
  size_t length = (size_t)(end - begin - 1);
  if (length >= sizeof process->name) {
    length = sizeof process->name - 1;
  }
  memcpy(process->name, begin + 1, length);
  return 1;
}

static int pid_order(const void *left, const void *right) {
  const Process *a = left, *b = right;
  return (a->pid > b->pid) - (a->pid < b->pid);
}

static Process *sample_processes(Monitor *monitor, size_t *count) {
  DIR *directory = opendir("/proc");
  if (!directory) {
    return NULL;
  }
  size_t capacity = 256;
  Process *rows = malloc(capacity * sizeof *rows);
  struct dirent *entry;
  while (rows && *count < PROCESS_LIMIT && (entry = readdir(directory))) {
    char *end;
    long pid = strtol(entry->d_name, &end, 10);
    if (pid < 1 || pid > INT_MAX || *end) {
      continue;
    }
    if (*count == capacity) {
      capacity *= 2;
      Process *next = realloc(rows, capacity * sizeof *rows);
      if (!next) {
        free(rows);
        rows = NULL;
        break;
      }
      rows = next;
    }
    if (read_process((int)pid, monitor->page_kib, rows + *count)) {
      ++*count;
    }
  }
  closedir(directory);
  if (rows) {
    qsort(rows, *count, sizeof *rows, pid_order);
  }
  return rows;
}

/* GTK gives the process the system's locale, whose decimal sign may be a comma. */
static void decimal(FILE *output, double value) {
  char text[G_ASCII_DTOSTR_BUF_SIZE];
  fputs(g_ascii_formatd(text, sizeof text, "%.1f", value), output);
}

static Cpu sample_cpu(void) {
  Cpu cpu = {0};
  FILE *file = fopen("/proc/stat", "r");
  if (!file) {
    return cpu;
  }
  Count v[8] = {0};
  if (fscanf(file, "cpu %llu %llu %llu %llu %llu %llu %llu %llu", v, v + 1, v + 2,
             v + 3, v + 4, v + 5, v + 6, v + 7) >= 4) {
    cpu.kernel = v[2] + v[5] + v[6];
    cpu.active = v[0] + v[1] + cpu.kernel + v[7];
    cpu.total = cpu.active + v[3] + v[4];
  }
  fclose(file);
  return cpu;
}

static Count delta(Count current, Count previous) {
  return current >= previous ? current - previous : 0;
}

static void memory(FILE *output) {
  FILE *file = fopen("/proc/meminfo", "r");
  Count total = 0, available = 0, swap = 0, free_swap = 0;
  char line[256];
  while (file && fgets(line, sizeof line, file)) {
    if (sscanf(line, "MemTotal: %llu", &total) == 1 ||
        sscanf(line, "MemAvailable: %llu", &available) == 1 ||
        sscanf(line, "SwapTotal: %llu", &swap) == 1) {
      continue;
    }
    sscanf(line, "SwapFree: %llu", &free_swap);
  }
  if (file) {
    fclose(file);
  }
  fprintf(output, "\t%llu\t%llu\t%llu\t%llu", delta(total, available), total,
          delta(swap, free_swap), swap);
}

static void memory_details(FILE *output) {
  FILE *file = fopen("/proc/meminfo", "r");
  Count commit = 0, limit = 0, paged = 0, nonpaged = 0, cached = 0, buffers = 0;
  char line[256];
  while (file && fgets(line, sizeof line, file)) {
    if (sscanf(line, "Committed_AS: %llu", &commit) == 1 ||
        sscanf(line, "CommitLimit: %llu", &limit) == 1 ||
        sscanf(line, "SReclaimable: %llu", &paged) == 1 ||
        sscanf(line, "SUnreclaim: %llu", &nonpaged) == 1 ||
        sscanf(line, "Cached: %llu", &cached) == 1) {
      continue;
    }
    sscanf(line, "Buffers: %llu", &buffers);
  }
  if (file) {
    fclose(file);
  }
  fprintf(output, "m\t%llu\t%llu\t%llu\t%llu\t%llu\n", commit, limit, paged, nonpaged,
          cached + buffers);
}

static long long now_ms(void) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (long long)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

static int drm_field(const char *line, const char *prefix, char *name, size_t size,
                     Count *value) {
  size_t length = strlen(prefix);
  if (strncmp(line, prefix, length)) {
    return 0;
  }
  const char *colon = strchr(line + length, ':');
  if (!colon || (size_t)(colon - line - length) >= size || colon == line + length) {
    return 0;
  }
  memcpy(name, line + length, (size_t)(colon - line - length));
  name[colon - line - length] = 0;
  *value = strtoull(colon + 1, NULL, 10);
  return 1;
}

static Count drm_name_key(const char *name) {
  Count key = 1469598103934665603ull;
  for (const unsigned char *at = (const unsigned char *)name; *at; at++) {
    key = (key ^ *at) * 1099511628211ull;
  }
  return key;
}

static int drm_engine(DrmClient *client, const char *name) {
  Count key = drm_name_key(name);
  for (int i = 0; i < client->count; i++) {
    if (client->engines[i] == key) {
      return i;
    }
  }
  if (client->count >= DRM_ENGINES) {
    return -1;
  }
  int index = client->count++;
  client->engines[index] = key;
  client->busy[index] = client->total[index] = client->capacity[index] = 0;
  return index;
}

static int drm_read(const char *path, DrmClient *client) {
  int fd = open(path, O_RDONLY | O_CLOEXEC | O_NONBLOCK);
  if (fd < 0) {
    return 0;
  }
  char text[4096];
  ssize_t size = read(fd, text, sizeof text - 1);
  close(fd);
  if (size <= 0) {
    return 0;
  }
  text[size] = 0;
  memset(client, 0, sizeof *client);
  for (char *line = strtok(text, "\n"); line; line = strtok(NULL, "\n")) {
    char name[64];
    Count value;
    if (!strncmp(line, "drm-client-id:", 14)) {
      client->client = strtoull(line + 14, NULL, 10);
      client->has_client = 1;
    } else if (!strncmp(line, "drm-pdev:", 9)) {
      client->device = drm_name_key(line + 9 + strspn(line + 9, " \t"));
    } else if (drm_field(line, "drm-engine-capacity-", name, sizeof name, &value)) {
      int index = drm_engine(client, name);
      if (index >= 0) {
        client->capacity[index] = value;
      }
    } else if (drm_field(line, "drm-engine-", name, sizeof name, &value)) {
      int index = drm_engine(client, name);
      if (index >= 0) {
        client->busy[index] = value;
      }
    } else if (drm_field(line, "drm-total-cycles-", name, sizeof name, &value)) {
      int index = drm_engine(client, name);
      if (index >= 0) {
        client->total[index] = value;
      }
    } else if (drm_field(line, "drm-cycles-", name, sizeof name, &value)) {
      int index = drm_engine(client, name);
      if (index >= 0) {
        client->busy[index] = value;
      }
    }
  }
  return client->has_client && client->count > 0;
}

static double drm_percent(Count busy_before, Count busy_now, Count total_before,
                          Count total_now, long long elapsed_ms, Count capacity) {
  if (busy_now < busy_before) {
    return 0;
  }
  double busy = (double)(busy_now - busy_before), percent;
  if (total_now > 0) {
    if (total_now <= total_before) {
      return 0;
    }
    percent = 100.0 * busy / (double)(total_now - total_before);
  } else {
    if (elapsed_ms <= 0) {
      return 0;
    }
    percent =
        100.0 * busy / ((double)elapsed_ms * 1e6 * (double)(capacity ? capacity : 1));
  }
  return percent > 100 ? 100 : percent;
}

static double drm_client_percent(Drm *drm, const DrmClient *client,
                                 long long elapsed_ms) {
  double best = -1;
  for (int engine = 0; engine < client->count; engine++) {
    int found = -1;
    for (int i = 0; i < drm->counter_count; i++) {
      DrmCounter *entry = drm->counters + i;
      if (entry->client == client->client && entry->device == client->device &&
          entry->engine == client->engines[engine]) {
        found = i;
        break;
      }
    }
    if (found >= 0) {
      DrmCounter *entry = drm->counters + found;
      double percent =
          drm_percent(entry->busy, client->busy[engine], entry->total,
                      client->total[engine], elapsed_ms, client->capacity[engine]);
      if (percent > best) {
        best = percent;
      }
    } else if (drm->counter_count < DRM_COUNTERS) {
      found = drm->counter_count++;
    }
    if (found >= 0) {
      drm->counters[found] = (DrmCounter){client->client,          client->device,
                                          client->engines[engine], client->busy[engine],
                                          client->total[engine],   1};
    }
  }
  return best;
}

static int drm_claim(Drm *drm, const DrmClient *client) {
  for (int i = 0; i < drm->seen_count; i++) {
    if (drm->seen_clients[i] == client->client &&
        drm->seen_devices[i] == client->device) {
      return 0;
    }
  }
  if (drm->seen_count >= DRM_CLIENTS) {
    return 0;
  }
  drm->seen_clients[drm->seen_count] = client->client;
  drm->seen_devices[drm->seen_count++] = client->device;
  return 1;
}

static void drm_process(Drm *drm, int pid, long long elapsed_ms, FILE *output) {
  char path[64];
  snprintf(path, sizeof path, "/proc/%d/fd", pid);
  DIR *directory = opendir(path);
  struct dirent *entry;
  while (directory && (entry = readdir(directory))) {
    if (entry->d_name[0] == '.') {
      continue;
    }
    char link[320], target[64];
    snprintf(link, sizeof link, "/proc/%d/fd/%s", pid, entry->d_name);
    ssize_t length = readlink(link, target, sizeof target - 1);
    if (length < 9 || strncmp(target, "/dev/dri/", 9)) {
      continue;
    }
    DrmClient client;
    snprintf(link, sizeof link, "/proc/%d/fdinfo/%s", pid, entry->d_name);
    if (!drm_read(link, &client)) {
      continue;
    }
    drm->found = 1;
    if (!drm_claim(drm, &client)) {
      continue;
    }
    double percent = drm_client_percent(drm, &client, elapsed_ms);
    if (percent >= 0 && elapsed_ms > 0) {
      fprintf(output, "g\t%d\t", pid);
      decimal(output, percent);
      fputc('\n', output);
    }
  }
  if (directory) {
    closedir(directory);
  }
}

static void drm_sample(Monitor *monitor, const Process *rows, size_t count,
                       FILE *output) {
  Drm *drm = &monitor->drm;
  long long now = now_ms();
  long long elapsed =
      drm->previous_ms >= 0 && now > drm->previous_ms ? now - drm->previous_ms : 0;
  drm->seen_count = 0;
  for (int i = 0; i < drm->counter_count; i++) {
    drm->counters[i].live = 0;
  }
  unsigned char *owned = count ? calloc(count, 1) : NULL;
  if (owned) {
    for (int w = 0; w < monitor->window_count; w++) {
      Process key = {.pid = monitor->window_pids[w]};
      Process *found = bsearch(&key, rows, count, sizeof *rows, pid_order);
      if (found) {
        owned[found - rows] = 1;
      }
    }
    for (int changed = 1, pass = 0; changed && pass < 64; pass++) {
      changed = 0;
      for (size_t i = 0; i < count; i++) {
        if (owned[i]) {
          continue;
        }
        Process key = {.pid = rows[i].parent};
        Process *parent = bsearch(&key, rows, count, sizeof *rows, pid_order);
        if (parent && owned[parent - rows]) {
          owned[i] = 1;
          changed = 1;
        }
      }
    }
    for (size_t i = 0; i < count; i++) {
      if (owned[i]) {
        drm_process(drm, rows[i].pid, elapsed, output);
      }
    }
    free(owned);
  }
  int kept = 0;
  for (int i = 0; i < drm->counter_count; i++) {
    if (drm->counters[i].live) {
      drm->counters[kept++] = drm->counters[i];
    }
  }
  drm->counter_count = kept;
  drm->previous_ms = now;
  if (drm->found) {
    fputs("gshares\n", output);
  }
}

typedef struct {
  unsigned pid;
  unsigned long long timestamp;
  unsigned sm, memory, encoder, decoder;
} NvmlSample;

typedef struct {
  char legacy_id[16];
  unsigned domain, bus, device, device_id, subsystem_id;
  char bus_id[32];
} NvmlPci;

typedef struct {
  unsigned gpu, memory;
} NvmlUtilization;

typedef struct {
  unsigned long long total, free, used;
} NvmlMemory;

// nvmlMemory_v2_t separates driver-reserved pages from allocated VRAM.
typedef struct {
  unsigned version;
  unsigned long long total, reserved, free, used;
} NvmlMemoryV2;

typedef struct {
  int (*init)(void);
  int (*count)(unsigned *);
  int (*handle)(unsigned, void **);
  int (*utilization)(void *, NvmlSample *, unsigned *, unsigned long long);
  int (*pci)(void *, NvmlPci *);
  int (*rates)(void *, NvmlUtilization *);
  int (*memory)(void *, NvmlMemory *);
  int (*memory_v2)(void *, NvmlMemoryV2 *);
} Nvml;

static int nvml_load(Nvml *nvml) {
  void *library = dlopen("libnvidia-ml.so.1", RTLD_LAZY | RTLD_LOCAL);
  if (!library) {
    return 0;
  }

  struct {
    void **slot;
    const char *name;
  } symbols[] = {{(void **)&nvml->init, "nvmlInit_v2"},
                 {(void **)&nvml->count, "nvmlDeviceGetCount_v2"},
                 {(void **)&nvml->handle, "nvmlDeviceGetHandleByIndex_v2"},
                 {(void **)&nvml->utilization, "nvmlDeviceGetProcessUtilization"},
                 {(void **)&nvml->pci, "nvmlDeviceGetPciInfo_v3"},
                 {(void **)&nvml->rates, "nvmlDeviceGetUtilizationRates"},
                 {(void **)&nvml->memory, "nvmlDeviceGetMemoryInfo"}};

  for (size_t i = 0; i < sizeof symbols / sizeof *symbols; i++) {
    *symbols[i].slot = dlsym(library, symbols[i].name);
    if (!*symbols[i].slot) {
      return 0;
    }
  }
  // Older NVIDIA drivers expose only the original memory query.
  *(void **)&nvml->memory_v2 = dlsym(library, "nvmlDeviceGetMemoryInfo_v2");
  return nvml->init() == 0;
}

static int helper_write(const char *text, size_t length) {
  while (length) {
    ssize_t written = write(STDOUT_FILENO, text, length);
    if (written < 0 && errno == EINTR) {
      continue;
    }
    if (written <= 0) {
      return 0;
    }
    text += written;
    length -= (size_t)written;
  }
  return 1;
}

static void helper_number(FILE *output, long long value) {
  if (value < 0) {
    fputs("-", output);
  } else {
    fprintf(output, "%lld", value);
  }
}

static int gpu_helper(void) {
  static NvmlSample samples[GPU_SAMPLES];
  static int pids[GPU_SHARES];
  static unsigned long long sums[GPU_SHARES];
  static unsigned counts[GPU_SHARES];
  prctl(PR_SET_NAME, "taskmgr-gpu");
  prctl(PR_SET_PDEATHSIG, SIGTERM);
  pid_t parent = getppid();
  Nvml nvml;
  unsigned total = 0;
  if (sizeof(NvmlSample) != 32 || sizeof(NvmlPci) != 68 || sizeof(NvmlMemory) != 24 ||
      !nvml_load(&nvml) || nvml.count(&total) || !total) {
    helper_write("X\n", 2);
    return 1;
  }
  if (total > GPU_DEVICES) {
    total = GPU_DEVICES;
  }
  void *devices[GPU_DEVICES] = {0};
  NvmlPci pci[GPU_DEVICES];
  int pci_ok[GPU_DEVICES];
  unsigned long long last_seen[GPU_DEVICES];
  time_t now = time(NULL);
  for (unsigned i = 0; i < total; i++) {
    if (nvml.handle(i, &devices[i])) {
      devices[i] = NULL;
    }
    pci_ok[i] = devices[i] && !nvml.pci(devices[i], &pci[i]);
    last_seen[i] = now > 1 ? (unsigned long long)(now - 1) * 1000000ull : 0;
  }
  int idle = 0;
  for (;;) {
    char *text = NULL;
    size_t length = 0;
    FILE *output = open_memstream(&text, &length);
    if (!output) {
      return 1;
    }
    fputs("T\n", output);
    for (unsigned i = 0; i < total; i++) {
      if (!devices[i]) {
        continue;
      }
      if (pci_ok[i]) {
        long long busy = -1, used = -1, size = -1;
        NvmlUtilization rates;
        if (!nvml.rates(devices[i], &rates)) {
          busy = rates.gpu;
        }
        if (nvml.memory_v2) {
          NvmlMemoryV2 memory = {.version = sizeof(NvmlMemoryV2) | (2u << 24)};
          if (!nvml.memory_v2(devices[i], &memory) && memory.total) {
            used = (long long)memory.used;
            size = (long long)memory.total;
          }
        } else {
          NvmlMemory memory;
          if (!nvml.memory(devices[i], &memory) && memory.total) {
            used = (long long)memory.used;
            size = (long long)memory.total;
          }
        }
        fprintf(output, "D %u %u %u ", pci[i].domain, pci[i].bus, pci[i].device);
        helper_number(output, busy);
        fputc(' ', output);
        helper_number(output, used);
        fputc(' ', output);
        helper_number(output, size);
        fputc('\n', output);
      }
      unsigned count = GPU_SAMPLES;
      if (nvml.utilization(devices[i], samples, &count, last_seen[i])) {
        continue;
      }
      if (count > GPU_SAMPLES) {
        count = GPU_SAMPLES;
      }
      int used = 0;
      unsigned long long newest = last_seen[i];
      for (unsigned j = 0; j < count; j++) {
        int pid = (int)(samples[j].pid & 0x7fffffff);
        if (samples[j].timestamp <= last_seen[i] || pid <= 0) {
          continue;
        }
        if (samples[j].timestamp > newest) {
          newest = samples[j].timestamp;
        }
        int k = 0;
        while (k < used && pids[k] != pid) {
          k++;
        }
        if (k == used) {
          if (used == GPU_SHARES) {
            continue;
          }
          pids[k] = pid;
          sums[k] = 0;
          counts[k] = 0;
          used++;
        }
        sums[k] += samples[j].sm;
        counts[k]++;
      }
      last_seen[i] = newest;
      for (int k = 0; k < used; k++) {
        fprintf(output, "%d %llu\n", pids[k], (sums[k] + counts[k] / 2) / counts[k]);
      }
    }
    fputs("E\n", output);
    if (fclose(output)) {
      free(text);
      return 1;
    }
    int written = helper_write(text, length);
    free(text);
    if (!written || getppid() != parent) {
      return 0;
    }
    int unread = 0;
    if (ioctl(STDOUT_FILENO, FIONREAD, &unread) || unread < 0) {
      return 1;
    }
    idle = (size_t)unread > length ? idle + 1 : 0;
    if (idle >= GPU_IDLE_TICKS) {
      return 0;
    }
    usleep(1000000);
    if (getppid() != parent) {
      return 0;
    }
  }
}

static void gpu_stop(GpuHelper *gpu) {
  if (gpu->pid > 0) {
    kill(gpu->pid, SIGTERM);
    while (waitpid(gpu->pid, NULL, 0) < 0 && errno == EINTR) {
    }
  }
  if (gpu->fd >= 0) {
    close(gpu->fd);
  }
  gpu->pid = 0;
  gpu->fd = -1;
  gpu->ready = 0;
  gpu->line_length = 0;
  gpu->overflow = 0;
}

static void gpu_start(GpuHelper *gpu) {
  if (access("/proc/driver/nvidia/version", R_OK)) {
    gpu->unavailable = 1;
    return;
  }
  int pipe_fds[2];
  if (pipe2(pipe_fds, O_CLOEXEC)) {
    return;
  }
  size_t count = 0;
  while (environ[count]) {
    count++;
  }
  char **env = calloc(count + 2, sizeof *env);
  if (!env) {
    close(pipe_fds[0]);
    close(pipe_fds[1]);
    return;
  }
  memcpy(env, environ, count * sizeof *env);
  env[count] = GPU_HELPER "=1";
  posix_spawn_file_actions_t actions;
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
  posix_spawn_file_actions_adddup2(&actions, pipe_fds[1], STDOUT_FILENO);
  char *args[] = {"taskmgr-gpu", NULL};
  pid_t pid;
  int failed = posix_spawn(&pid, "/proc/self/exe", &actions, NULL, args, env);
  posix_spawn_file_actions_destroy(&actions);
  free(env);
  close(pipe_fds[1]);
  if (failed) {
    close(pipe_fds[0]);
    return;
  }
  fcntl(pipe_fds[0], F_SETFL, fcntl(pipe_fds[0], F_GETFL) | O_NONBLOCK);
  gpu->pid = pid;
  gpu->fd = pipe_fds[0];
  gpu->staging.device_count = gpu->staging.share_count = 0;
}

static int gpu_field(const char **cursor, long long *value) {
  const char *text = *cursor;
  if (*text == '-') {
    *value = -1;
    text++;
  } else {
    char *end;
    errno = 0;
    unsigned long long number = strtoull(text, &end, 10);
    if (end == text || errno || number > LLONG_MAX) {
      return 0;
    }
    *value = (long long)number;
    text = end;
  }
  if (*text == ' ') {
    text++;
  } else if (*text) {
    return 0;
  }
  *cursor = text;
  return 1;
}

static void gpu_line(GpuHelper *gpu, const char *text) {
  GpuReadings *staging = &gpu->staging;
  if (!strcmp(text, "T")) {
    staging->device_count = staging->share_count = 0;
  } else if (!strcmp(text, "E")) {
    gpu->current = *staging;
    gpu->ready = 1;
  } else if (!strcmp(text, "X")) {
    gpu->unavailable = 1;
    gpu->ready = 0;
  } else if (text[0] == 'D' && text[1] == ' ') {
    long long values[6];
    const char *cursor = text + 2;
    for (int i = 0; i < 6; i++) {
      if (!gpu_field(&cursor, &values[i])) {
        return;
      }
    }
    if (*cursor || values[0] < 0 || values[1] < 0 || values[2] < 0 ||
        values[0] > UINT_MAX || values[1] > UINT_MAX || values[2] > UINT_MAX ||
        staging->device_count == GPU_DEVICES) {
      return;
    }
    staging->devices[staging->device_count++] =
        (GpuDevice){(unsigned)values[0], (unsigned)values[1], (unsigned)values[2],
                    values[3],           values[4],           values[5]};
  } else {
    int pid, percent, end = 0;
    if (sscanf(text, "%d %d%n", &pid, &percent, &end) == 2 && !text[end] && pid > 0 &&
        percent >= 0 && staging->share_count < GPU_SHARES) {
      staging->pids[staging->share_count] = pid;
      staging->percent[staging->share_count++] = percent;
    }
  }
}

static void gpu_poll(GpuHelper *gpu) {
  if (gpu->unavailable) {
    return;
  }
  if (gpu->pid <= 0) {
    gpu_start(gpu);
    if (gpu->pid <= 0) {
      return;
    }
  }
  char buffer[4096];
  for (;;) {
    ssize_t count = read(gpu->fd, buffer, sizeof buffer);
    if (count < 0 && errno == EINTR) {
      continue;
    }
    if (count < 0) {
      return;
    }
    if (count == 0) {
      int unavailable = gpu->unavailable;
      gpu_stop(gpu);
      gpu->unavailable = unavailable;
      return;
    }
    for (ssize_t i = 0; i < count; i++) {
      if (buffer[i] == '\n') {
        gpu->line[gpu->line_length] = 0;
        if (!gpu->overflow) {
          gpu_line(gpu, gpu->line);
        }
        gpu->line_length = 0;
        gpu->overflow = 0;
      } else if (gpu->line_length + 1 < sizeof gpu->line) {
        gpu->line[gpu->line_length++] = buffer[i];
      } else {
        gpu->overflow = 1;
      }
    }
    if (gpu->unavailable) {
      gpu_stop(gpu);
      gpu->unavailable = 1;
      return;
    }
  }
}

static const GpuDevice *gpu_device(const GpuHelper *gpu, const char *card) {
  if (!gpu->ready) {
    return NULL;
  }
  char path[512], target[PATH_MAX];
  snprintf(path, sizeof path, "/sys/class/drm/%s/device", card);
  if (!realpath(path, target)) {
    return NULL;
  }
  const char *name = strrchr(target, '/');
  unsigned domain, bus, slot, function;
  if (!name || sscanf(name + 1, "%x:%x:%x.%x", &domain, &bus, &slot, &function) != 4) {
    return NULL;
  }
  for (int i = 0; i < gpu->current.device_count; i++) {
    const GpuDevice *device = &gpu->current.devices[i];
    if (device->domain == domain && device->bus == bus && device->slot == slot) {
      return device;
    }
  }
  return NULL;
}

static int drm_counter(const char *card, const char *attribute, Count *value) {
  char path[512];
  snprintf(path, sizeof path, "/sys/class/drm/%s/device/%s", card, attribute);
  FILE *file = fopen(path, "r");
  if (!file) {
    return 0;
  }
  int read = fscanf(file, "%llu", value);
  fclose(file);
  return read == 1;
}

static void graphics(FILE *output, const GpuHelper *gpu) {
  DIR *directory = opendir("/sys/class/drm");
  struct dirent *card;
  while (directory && (card = readdir(directory))) {
    if (strncmp(card->d_name, "card", 4) || !card->d_name[4] ||
        card->d_name[4 + strspn(card->d_name + 4, "0123456789")]) {
      continue;
    }
    Count busy = 0, used = 0, total = 0;
    int has_busy = drm_counter(card->d_name, "gpu_busy_percent", &busy);
    drm_counter(card->d_name, "mem_info_vram_used", &used);
    drm_counter(card->d_name, "mem_info_vram_total", &total);
    const GpuDevice *external =
        has_busy || total ? NULL : gpu_device(gpu, card->d_name);
    if (external) {
      has_busy = external->busy >= 0;
      busy = has_busy ? (Count)external->busy : 0;
      used = external->used >= 0 ? (Count)external->used : 0;
      total = external->total >= 0 ? (Count)external->total : 0;
    }
    if (has_busy || total) {
      fprintf(output, "gpu\t%s\t", card->d_name);
      if (has_busy) {
        fprintf(output, "%llu", busy);
      }
      fprintf(output, "\t%llu\t%llu\n", used / 1024, total / 1024);
    }
  }
  if (directory) {
    closedir(directory);
  }
  if (gpu->ready) {
    fputs("gshares\n", output);
  }
  for (int i = 0; gpu->ready && i < gpu->current.share_count; i++) {
    fprintf(output, "g\t%d\t%d\n", gpu->current.pids[i], gpu->current.percent[i]);
  }
}

static void label(FILE *output, const unsigned char *text, size_t length) {
  for (size_t i = 0; i < length; i++) {
    unsigned char byte = text[i];
    if (byte < ' ' || byte == 127) {
      byte = ' ';
    }
    fputc(byte, output);
  }
  fputc('\n', output);
}

static Display *display(Monitor *monitor) {
  if (!monitor->display) {
    monitor->display = XOpenDisplay(NULL);
  }
  return monitor->display;
}

static unsigned char *property(Display *dpy, Window window, const char *name, Atom type,
                               int bits, unsigned long *count) {
  Atom actual;
  int size;
  unsigned long after;
  unsigned char *value = NULL;
  if (XGetWindowProperty(dpy, window, XInternAtom(dpy, name, False), 0, PROPERTY_WORDS,
                         False, type, &actual, &size, count, &after,
                         &value) != Success ||
      actual != type || size != bits || !*count) {
    if (value) {
      XFree(value);
    }
    return NULL;
  }
  return value;
}

static int ignore_window_error(Display *dpy, XErrorEvent *event) {
  (void)dpy;
  (void)event;
  return 0;
}

static void applications(Monitor *monitor, FILE *output) {
  Display *dpy = display(monitor);
  if (!dpy) {
    return;
  }
  unsigned long count = 0;
  unsigned char *list =
      property(dpy, DefaultRootWindow(dpy), "_NET_CLIENT_LIST", XA_WINDOW, 32, &count);
  if (!list) {
    return;
  }
  fputs("windows\n", output);
  monitor->window_count = 0;
  XErrorHandler previous = XSetErrorHandler(ignore_window_error);
  Atom utf8 = XInternAtom(dpy, "UTF8_STRING", False);
  for (unsigned long i = 0; i < count; i++) {
    Window window = ((unsigned long *)list)[i];
    unsigned long length = 0;
    unsigned char *name = property(dpy, window, "_NET_WM_NAME", utf8, 8, &length);
    if (!name) {
      name = property(dpy, window, "WM_NAME", XA_STRING, 8, &length);
    }
    if (name) {
      unsigned long size = 0;
      unsigned char *pid = property(dpy, window, "_NET_WM_PID", XA_CARDINAL, 32, &size);
      fprintf(output, "w\t%lu\t%lu\t", window, pid ? *(unsigned long *)pid : 0);
      if (pid && *(unsigned long *)pid > 0 && monitor->window_count < WINDOW_LIMIT) {
        monitor->window_pids[monitor->window_count++] = (int)*(unsigned long *)pid;
      }
      label(output, name, length < 512 ? length : 512);
      if (pid) {
        XFree(pid);
      }
      XFree(name);
    }
  }
  XSync(dpy, False);
  XSetErrorHandler(previous);
  XFree(list);
}

static ZxValue snapshot(ZxRuntime *runtime, Monitor *monitor) {
  size_t count = 0, length = 0;
  Process *rows = sample_processes(monitor, &count);
  if (!rows) {
    return zx_utf8(runtime, "Could not read processes");
  }
  char *buffer = NULL;
  FILE *output = open_memstream(&buffer, &length);
  if (!output) {
    free(rows);
    return zx_utf8(runtime, "Could not open process snapshot");
  }
  Cpu cpu = sample_cpu();
  Count elapsed = monitor->cpu.total ? delta(cpu.total, monitor->cpu.total) : 0;
  double percent = elapsed ? 100.0 / elapsed : 0;
  fputs("ok\t", output);
  decimal(output, delta(cpu.active, monitor->cpu.active) * percent);
  fputc('\t', output);
  decimal(output, delta(cpu.kernel, monitor->cpu.kernel) * percent);
  memory(output);
  fprintf(output, "\t%ld\t%zu\t%d\n", monitor->cpus, count, getpid());
  memory_details(output);
  gpu_poll(&monitor->gpu);
  graphics(output, &monitor->gpu);
  applications(monitor, output);
  drm_sample(monitor, rows, count, output);
  for (size_t i = 0; i < count; i++) {
    Process *row = rows + i;
    Process *before = monitor->count ? bsearch(row, monitor->previous, monitor->count,
                                               sizeof *row, pid_order)
                                     : NULL;
    double load = before && before->start == row->start
                      ? delta(row->ticks, before->ticks) * percent * monitor->cpus
                      : 0;
    fprintf(output, "p\t%d\t%d\t%llu\t", row->pid, row->parent, row->start);
    decimal(output, load);
    fprintf(output, "\t%llu\t%llu\t%d\t", row->ticks / monitor->hz, row->memory,
            row->threads);
    label(output, (unsigned char *)row->name, strlen(row->name));
  }
  free(monitor->previous);
  monitor->previous = rows;
  monitor->count = count;
  monitor->cpu = cpu;
  if (fclose(output)) {
    free(buffer);
    return zx_utf8(runtime, "Could not finish process snapshot");
  }
  ZxValue result = zx_utf8_bytes(runtime, buffer, length);
  free(buffer);
  return result;
}

static const char *end_process(Monitor *monitor, int pid, Count start) {
  if (pid <= 1 || pid == getpid()) {
    return "The Task Manager host cannot end this process";
  }
  int handle = (int)syscall(SYS_pidfd_open, pid, 0);
  if (handle < 0) {
    return "Could not open process";
  }
  Process process;
  const char *result = "The selected process has exited";
  if (read_process(pid, monitor->page_kib, &process) && process.start == start) {
    result = syscall(SYS_pidfd_send_signal, handle, SIGTERM, NULL, 0) == 0
                 ? "ok"
                 : "Could not end process";
  }
  close(handle);
  return result;
}

static const char *window_command(Monitor *monitor, Window window, int closing) {
  Display *dpy = display(monitor);
  if (!dpy || !window) {
    return "Window controls require an X11 window manager";
  }
  Window root = DefaultRootWindow(dpy);
  unsigned long count = 0;
  unsigned char *list = property(dpy, root, "_NET_CLIENT_LIST", XA_WINDOW, 32, &count);
  int found = 0;
  for (unsigned long i = 0; list && i < count; i++) {
    found |= ((unsigned long *)list)[i] == window;
  }
  if (list) {
    XFree(list);
  }
  if (!found) {
    return "The selected window has closed";
  }
  XEvent event = {0};
  event.xclient.type = ClientMessage;
  event.xclient.window = window;
  event.xclient.message_type =
      XInternAtom(dpy, closing ? "_NET_CLOSE_WINDOW" : "_NET_ACTIVE_WINDOW", False);
  event.xclient.format = 32;
  event.xclient.data.l[0] = closing ? CurrentTime : 2;
  event.xclient.data.l[1] = closing ? 2 : CurrentTime;
  if (!XSendEvent(dpy, root, False, SubstructureRedirectMask | SubstructureNotifyMask,
                  &event)) {
    return "Could not send window request";
  }
  XFlush(dpy);
  return "ok";
}

static char *run_failure(const char *name, const char *reason) {
  return g_strdup_printf("Could not start %s: %s", name, reason);
}

/* Ask the shell about its own syntax and first command. Later commands of a
 * pipeline or list run after it has started, so they cannot be known here. */
static char *shell_problem(const char *command) {
  char *check[] = {"/bin/sh", "-n", "-c", (char *)command, NULL};
  int status = 0;
  if (!g_spawn_sync(NULL, check, NULL, G_SPAWN_STDERR_TO_DEV_NULL, NULL, NULL, NULL,
                    NULL, &status, NULL) ||
      status) {
    return run_failure(command, "invalid shell syntax");
  }
  const char *word = command + strspn(command, " \t\n");
  for (;;) {
    size_t name = strspn(word, G_CSET_A_2_Z G_CSET_a_2_z G_CSET_DIGITS "_");
    size_t length = strcspn(word, " \t\n");
    if (!name || word[name] != '=' || strcspn(word, "'\"\\$`(") < length) {
      break;
    }
    word += length;
    word += strspn(word, " \t\n");
  }
  size_t length = strcspn(word, " \t\n|&;<>");
  if (!length || strcspn(word, "'\"\\$`(){}*?[]~=#!") < length) {
    return NULL;
  }
  char *program = g_strndup(word, length);
  char *find[] = {"/bin/sh", "-c", "command -v \"$1\"", "sh", program, NULL};
  int found = g_spawn_sync(NULL, find, NULL,
                           G_SPAWN_STDOUT_TO_DEV_NULL | G_SPAWN_STDERR_TO_DEV_NULL,
                           NULL, NULL, NULL, NULL, &status, NULL) &&
              !status;
  char *problem =
      found ? NULL : run_failure(program, "command not found or not executable");
  g_free(program);
  return problem;
}

/* Start a plain command itself, so a failed exec names its reason. Commands
 * that use shell syntax go through /bin/sh. Return NULL once it has started. */
static char *run(const char *command) {
  char **args = NULL;
  int shell = strpbrk(command, "|&;<>()$`*?[]#~={}!\n") != NULL;
  if (shell) {
    char *problem = shell_problem(command);
    if (problem) {
      return problem;
    }
    char *line[] = {"/bin/sh", "-c", (char *)command, NULL};
    args = g_strdupv(line);
  } else if (!g_shell_parse_argv(command, NULL, &args, NULL)) {
    return run_failure(command, "invalid shell syntax");
  }
  GError *error = NULL;
  char *problem = NULL;
  if (!g_spawn_async(NULL, args, NULL, G_SPAWN_SEARCH_PATH, NULL, NULL, NULL, &error)) {
    const char *reason = error->message;
    if (g_error_matches(error, G_SPAWN_ERROR, G_SPAWN_ERROR_NOENT)) {
      reason = "command not found";
    } else if (g_error_matches(error, G_SPAWN_ERROR, G_SPAWN_ERROR_ACCES)) {
      reason = "permission denied";
    }
    problem = run_failure(args[0], reason);
    g_error_free(error);
  }
  g_strfreev(args);
  return problem;
}

static ZxValue call(ZxRuntime *runtime, void *opaque, ZxValue input) {
  Monitor *monitor = opaque;
  if (input.type != ZX_STRING || input.heap->length > 4096) {
    return zx_utf8(runtime, "Invalid task request");
  }
  for (size_t i = 0; i < input.heap->length; i++) {
    if (!input.heap->text[i]) {
      return zx_utf8(runtime, "Invalid task request");
    }
  }
  char *text = zx_to_utf8(runtime, input);
  if (!strcmp(text, "snapshot")) {
    free(text);
    return snapshot(runtime, monitor);
  }
  if (!strcmp(text, "tab")) {
    free(text);
    const char *tab = getenv("TASKMGR_TAB");
    int known = tab && (!strcmp(tab, "applications") || !strcmp(tab, "processes") ||
                        !strcmp(tab, "performance"));
    return zx_utf8(runtime, known ? tab : "");
  }
  int end = 0, pid;
  Count start;
  unsigned long window;
  const char *result = "Invalid task request";
  if (sscanf(text, "end\t%d\t%llu%n", &pid, &start, &end) == 2 && !text[end]) {
    result = end_process(monitor, pid, start);
  } else if (sscanf(text, "activate\t%lu%n", &window, &end) == 1 && !text[end]) {
    result = window_command(monitor, window, 0);
  } else if (sscanf(text, "close\t%lu%n", &window, &end) == 1 && !text[end]) {
    result = window_command(monitor, window, 1);
  } else if (!strncmp(text, "run\t", 4) && text[4]) {
    char *problem = run(text + 4);
    ZxValue reply = zx_utf8(runtime, problem ? problem : "ok");
    g_free(problem);
    free(text);
    return reply;
  }
  free(text);
  return zx_utf8(runtime, result);
}

static void dispose(void *opaque) {
  Monitor *monitor = opaque;
  gpu_stop(&monitor->gpu);
  if (monitor->display) {
    XCloseDisplay(monitor->display);
  }
  free(monitor->previous);
  free(monitor);
}

void zx_taskmgr_prepare(ZxRuntime *runtime, void *platform) {
  (void)platform;
  if (getenv(GPU_HELPER)) {
    _exit(gpu_helper());
  }
  Monitor *monitor = calloc(1, sizeof *monitor);
  if (!monitor) {
    return;
  }
  monitor->hz = sysconf(_SC_CLK_TCK);
  monitor->cpus = sysconf(_SC_NPROCESSORS_ONLN);
  monitor->page_kib = sysconf(_SC_PAGESIZE) / 1024;
  monitor->gpu.fd = -1;
  monitor->drm.previous_ms = -1;
  if (monitor->hz <= 0 || monitor->cpus <= 0 || monitor->page_kib <= 0) {
    free(monitor);
    return;
  }
  zx_register_service(runtime, "taskmgr", call, monitor, dispose);
}
