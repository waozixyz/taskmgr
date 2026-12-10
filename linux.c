#define _GNU_SOURCE
#include "services.h"
#include "zx/heap.h"

#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <dirent.h>
#include <glib.h>
#include <limits.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

#define PROCESS_LIMIT 32768
#define PROPERTY_WORDS 16384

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
  Process *previous;
  size_t count;
  Cpu cpu;
  long hz, cpus, page_kib;
  Display *display;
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

static void graphics(FILE *output) {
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
  fprintf(output, "ok\t%.1f\t%.1f", delta(cpu.active, monitor->cpu.active) * percent,
          delta(cpu.kernel, monitor->cpu.kernel) * percent);
  memory(output);
  fprintf(output, "\t%ld\t%zu\t%d\n", monitor->cpus, count, getpid());
  graphics(output);
  applications(monitor, output);
  for (size_t i = 0; i < count; i++) {
    Process *row = rows + i;
    Process *before = monitor->count ? bsearch(row, monitor->previous, monitor->count,
                                               sizeof *row, pid_order)
                                     : NULL;
    double load = before && before->start == row->start
                      ? delta(row->ticks, before->ticks) * percent * monitor->cpus
                      : 0;
    fprintf(output, "p\t%d\t%d\t%llu\t%.1f\t%llu\t%llu\t%d\t", row->pid, row->parent,
            row->start, load, row->ticks / monitor->hz, row->memory, row->threads);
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

static const char *run(const char *command) {
  char *args[] = {"/bin/sh", "-c", (char *)command, NULL};
  return g_spawn_async(NULL, args, NULL, 0, NULL, NULL, NULL, NULL)
             ? "ok"
             : "Could not start command";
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
    result = run(text + 4);
  }
  free(text);
  return zx_utf8(runtime, result);
}

static void dispose(void *opaque) {
  Monitor *monitor = opaque;
  if (monitor->display) {
    XCloseDisplay(monitor->display);
  }
  free(monitor->previous);
  free(monitor);
}

void zx_taskmgr_prepare(ZxRuntime *runtime, void *platform) {
  (void)platform;
  Monitor *monitor = calloc(1, sizeof *monitor);
  if (!monitor) {
    return;
  }
  monitor->hz = sysconf(_SC_CLK_TCK);
  monitor->cpus = sysconf(_SC_NPROCESSORS_ONLN);
  monitor->page_kib = sysconf(_SC_PAGESIZE) / 1024;
  if (monitor->hz <= 0 || monitor->cpus <= 0 || monitor->page_kib <= 0) {
    free(monitor);
    return;
  }
  zx_register_service(runtime, "taskmgr", call, monitor, dispose);
}
