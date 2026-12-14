package com.ziran.modules;

import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Debug;
import android.os.Process;
import android.os.StatFs;
import android.os.SystemClock;
import android.provider.Settings;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Launcher visibility and running-process visibility are separate Android APIs. */
public final class TaskManager {
    private final Context context;
    private final ActivityManager manager;
    private final PackageManager packages;
    private final Set<String> visible = new HashSet<>();
    private long previousTime, previousCpu;

    public TaskManager(Context context) {
        this.context = context;
        manager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        packages = context.getPackageManager();
    }

    private String applications() throws JSONException {
        Intent launcher =
            new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> apps = packages.queryIntentActivities(launcher, 0);
        Collections.sort(apps, new ResolveInfo.DisplayNameComparator(packages));
        JSONArray rows = new JSONArray();
        visible.clear();
        for (ResolveInfo app : apps) {
            String id = app.activityInfo.packageName;
            if (app.activityInfo.exported && visible.add(id)) {
                rows.put(new JSONObject().put("id", id).put(
                    "name", app.loadLabel(packages).toString()));
            }
        }
        return rows.toString();
    }

    private String sample() throws JSONException {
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
                .put("pss", Debug.getPss() * 1024L)
                .put("cpuTime", cpu);
        if (previousTime > 0 && now > previousTime) {
            result.put("cpu", 100.0 * (cpu - previousCpu) / (now - previousTime));
        }
        previousTime = now;
        previousCpu = cpu;
        JSONArray processes = new JSONArray();
        List<ActivityManager.RunningAppProcessInfo> running =
            manager.getRunningAppProcesses();
        if (running != null) {
            for (ActivityManager.RunningAppProcessInfo process : running) {
                processes.put(new JSONObject()
                        .put("id", process.pid)
                        .put("name", process.processName)
                        .put("foreground",
                            process.importance <= ActivityManager.RunningAppProcessInfo
                                    .IMPORTANCE_FOREGROUND));
            }
        }
        return result.put("processes", processes).toString();
    }

    public String call(String request) {
        try {
            if ("apps".equals(request))
                return applications();
            if ("sample".equals(request))
                return sample();
            int split = request.indexOf('\t');
            if (split < 0)
                return null;
            String action = request.substring(0, split),
                   id = request.substring(split + 1);
            if (!visible.contains(id))
                return null;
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

    public void close() {
        visible.clear();
    }
}
