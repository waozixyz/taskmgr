package com.ziran.modules;

import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Debug;
import android.os.Process;
import android.os.StatFs;
import android.os.SystemClock;
import android.provider.Settings;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.text.Collator;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Launcher visibility and running-process visibility are separate Android APIs. */
public final class TaskManager {
    private final Context context;
    private final ActivityManager manager;
    private final PackageManager packages;
    private volatile Set<String> visible = Collections.emptySet();
    private volatile String appReport;
    private boolean loadingApps;
    private long previousTime, previousCpu;

    public TaskManager(Context context) {
        this.context = context;
        manager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        packages = context.getPackageManager();
    }

    private static final class Launcher {
        final String id, name;

        Launcher(String id, String name) {
            this.id = id;
            this.name = name;
        }
    }

    // Resolve each label once. PackageManager can load resources from other
    // APKs, so neither label lookup nor collation belongs on the UI thread.
    private void collectApps() {
        Set<String> ids = new HashSet<>();
        String report = null;
        try {
            Intent launcher =
                new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
            List<Launcher> entries = new ArrayList<>();
            for (ResolveInfo app : packages.queryIntentActivities(launcher, 0)) {
                if (closed)
                    return;
                if (app.activityInfo.exported) {
                    entries.add(new Launcher(app.activityInfo.packageName,
                        app.loadLabel(packages).toString()));
                }
            }
            Collator order = Collator.getInstance();
            Collections.sort(entries, (a, b) -> order.compare(a.name, b.name));
            JSONArray rows = new JSONArray();
            for (Launcher app : entries) {
                if (ids.add(app.id)) {
                    rows.put(new JSONObject().put("id", app.id).put("name", app.name));
                }
            }
            report = rows.toString();
        } catch (JSONException | RuntimeException error) {
            ids.clear();
        } finally {
            synchronized (this) {
                loadingApps = false;
                if (!closed) {
                    visible = ids;
                    appReport = report;
                }
            }
        }
    }

    private synchronized String applications(boolean refresh) {
        if (closed)
            return null;
        if (refresh && !loadingApps) {
            loadingApps = true;
            new Thread(this::collectApps, "TaskManagerApplications").start();
        }
        return loadingApps ? "pending" : appReport;
    }

    private static final Pattern PROCESS =
        Pattern.compile("^\\s*(?:Proc|Pers)\\s*#\\s*\\d+:.*?\\s(\\d+):([^/\\s]+)/"
            + "[^\\s]+\\s+\\(([^)]+)\\).*");
    private volatile JSONObject system;
    private volatile long ownPss;
    private volatile boolean reading, closed;
    private volatile long nextRead;
    private volatile String diagnostic;
    private volatile java.lang.Process query;

    // Ask ActivityManager only for its process priority list, not activity contents.
    private boolean canInspect() {
        if (context.checkCallingOrSelfPermission("android.permission.DUMP")
            != PackageManager.PERMISSION_GRANTED)
            return false;
        android.app.AppOpsManager ops =
            (android.app.AppOpsManager) context.getSystemService(
                Context.APP_OPS_SERVICE);
        int access = ops.checkOpNoThrow(android.app.AppOpsManager.OPSTR_GET_USAGE_STATS,
            Process.myUid(), context.getPackageName());
        return access == android.app.AppOpsManager.MODE_ALLOWED
            || (access == android.app.AppOpsManager.MODE_DEFAULT
                && context.checkCallingOrSelfPermission(
                       "android.permission.PACKAGE_USAGE_STATS")
                    == PackageManager.PERMISSION_GRANTED);
    }
    private final java.util.Map<String, String> labels = new java.util.HashMap<>();
    // Resolve service-only packages on the snapshot worker, once per package.
    private String label(String process) {
        int colon = process.indexOf(':');
        String id = colon < 0 ? process : process.substring(0, colon);
        if (!labels.containsKey(id)) {
            try {
                labels.put(id,
                    packages.getApplicationLabel(packages.getApplicationInfo(id, 0))
                        .toString());
            } catch (PackageManager.NameNotFoundException | SecurityException ignored) {
                labels.put(id, null);
            }
        }
        return labels.get(id);
    }
    private void collect() {
        List<JSONObject> rows = new ArrayList<>();
        try {
            java.lang.Process child =
                new ProcessBuilder("/system/bin/dumpsys", "-t", "10", "activity", "oom")
                    .redirectErrorStream(true)
                    .start();
            query = child;
            try (BufferedReader lines = new BufferedReader(
                     new InputStreamReader(child.getInputStream(), "UTF-8"))) {
                String line;
                while (!closed && (line = lines.readLine()) != null) {
                    if (line.contains("Permission Denial")) {
                        diagnostic = "Android denied the activity report";
                        break;
                    }
                    Matcher match = PROCESS.matcher(line);
                    if (match.matches()) {
                        int pid = Integer.parseInt(match.group(1));
                        rows.add(new JSONObject()
                                .put("id", pid)
                                .put("name", match.group(2))
                                .putOpt("label", label(match.group(2)))
                                .put("state", match.group(3)));
                    }
                }
            } finally {
                child.destroy();
                query = null;
            }
            if (closed)
                return;
            if (rows.isEmpty()) {
                if (diagnostic == null)
                    diagnostic = "No processes returned by Android";
                return;
            }
            int[] pids = new int[rows.size()];
            for (int i = 0; i < pids.length; i++)
                pids[i] = rows.get(i).getInt("id");
            Debug.MemoryInfo[] memory = manager.getProcessMemoryInfo(pids);
            for (int i = 0; i < pids.length && i < memory.length; i++) {
                if (memory[i] != null && memory[i].getTotalPss() > 0)
                    rows.get(i).put("memory", memory[i].getTotalPss() * 1024L);
            }
            ownPss = Debug.getPss() * 1024L;
            system = new JSONObject()
                         .put("rows", new JSONArray(rows))
                         .put("at", SystemClock.elapsedRealtime());
            diagnostic = null;
        } catch (RuntimeException | IOException | JSONException e) {
            diagnostic = "System report unavailable";
        } finally {
            nextRead = SystemClock.elapsedRealtime() + 6000;
            reading = false;
        }
    }
    private synchronized void beginReport(boolean refresh) {
        if (closed || reading || (!refresh && SystemClock.elapsedRealtime() < nextRead))
            return;
        reading = true;
        new Thread(this::collect, "TaskManagerSnapshot").start();
    }

    private String sample(boolean refresh, String known) throws JSONException {
        ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
        manager.getMemoryInfo(memory);
        StatFs disk = new StatFs(context.getFilesDir().getPath());
        long now = SystemClock.elapsedRealtime();
        long cpu = Process.getElapsedCpuTime();
        JSONObject result =
            new JSONObject()
                .put("total", memory.totalMem)
                .put("free", memory.availMem)
                .put("low", memory.lowMemory)
                .put("storage", disk.getTotalBytes())
                .put("available", disk.getAvailableBytes())
                .put("cores", Runtime.getRuntime().availableProcessors())
                .put("uptime", now)
                .put("pid", Process.myPid())
                .putOpt("pss", ownPss > 0 ? Long.valueOf(ownPss) : null)
                .put("cpuTime", cpu);
        if (previousTime > 0 && now > previousTime) {
            result.put("cpu", 100.0 * (cpu - previousCpu) / (now - previousTime));
        }
        previousTime = now;
        previousCpu = cpu;
        boolean inspect = canInspect();
        if (inspect)
            beginReport(refresh);
        result.put("inspection", inspect)
            .put("reading", reading)
            .put("canEnd", Build.VERSION.SDK_INT < 34)
            .put("packageName", context.getPackageName());
        JSONObject report = system;
        if (diagnostic != null)
            result.put("error", diagnostic);
        if (inspect && report != null) {
            long at = report.getLong("at");
            result.put("sampleTime", at);
            // Each consumer acknowledges its last complete report. Polls between
            // reports only need the changing counters and permission state.
            if (!Long.toString(at).equals(known))
                result.put("processes", report.getJSONArray("rows"));
            return result.toString();
        }
        JSONArray processes = new JSONArray();
        if (!inspect) {
            result.put("pss", Debug.getPss() * 1024L);
            List<ActivityManager.RunningAppProcessInfo> running =
                manager.getRunningAppProcesses();
            if (running != null)
                for (ActivityManager.RunningAppProcessInfo process : running) {
                    JSONObject row =
                        new JSONObject()
                            .put("id", process.pid)
                            .put("name", process.processName)
                            .put("state",
                                process.importance <= ActivityManager
                                            .RunningAppProcessInfo.IMPORTANCE_FOREGROUND
                                    ? "foreground"
                                    : "background");
                    if (process.pid == Process.myPid())
                        row.put("memory", result.getLong("pss"))
                            .putOpt("cpu", result.opt("cpu"));
                    processes.put(row);
                }
        }
        return result.put("processes", processes).toString();
    }

    public String call(String request) {
        try {
            if ("apps".equals(request) || "apps.poll".equals(request))
                return applications("apps".equals(request));
            if ("report.pending".equals(request))
                return reading ? "pending" : "ready";
            if ("sample".equals(request) || "refresh".equals(request))
                return sample("refresh".equals(request), null);
            if (request.startsWith("sample\t"))
                return sample(false, request.substring(7));
            int split = request.indexOf('\t');
            if (split < 0)
                return null;
            String action = request.substring(0, split),
                   id = request.substring(split + 1);
            if (!visible.contains(id))
                return null;
            if ("end".equals(action)) {
                if (Build.VERSION.SDK_INT >= 34 || context.getPackageName().equals(id))
                    return null;
                manager.killBackgroundProcesses(id);
                nextRead = 0;
                return "ok";
            }
            Intent intent;
            if ("open".equals(action))
                intent = packages.getLaunchIntentForPackage(id);
            else if ("settings".equals(action))
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", id, null));
            else
                return null;
            if (intent == null)
                return null;
            context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return "ok";
        } catch (JSONException | RuntimeException error) {
            return null;
        }
    }

    public synchronized void close() {
        closed = true;
        java.lang.Process current = query;
        if (current != null)
            current.destroy();
        visible = Collections.emptySet();
        appReport = null;
    }
}
