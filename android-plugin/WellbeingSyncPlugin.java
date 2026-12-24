package com.daytracker.app;

import android.app.AppOpsManager;
import android.app.usage.UsageStats;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Process;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Optional native Capacitor plugin that reads today's Android Digital Wellbeing
 * app usage via UsageStatsManager (requires user-granted Usage Access permission).
 *
 * See README.md for the exact AndroidManifest permission and MainActivity registration.
 * Note: Sleep & steps require Android Health Connect if you also want automatic sleep capture.
 */
@CapacitorPlugin(name = "WellbeingSync")
public class WellbeingSyncPlugin extends Plugin {

    @SuppressWarnings("deprecation")
    private boolean isUsageAccessGranted() {
        Context ctx = getContext();
        AppOpsManager appOps = (AppOpsManager) ctx.getSystemService(Context.APP_OPS_SERVICE);
        if (appOps == null) return false;
        int mode;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            mode = appOps.unsafeCheckOpNoThrow(
                    AppOpsManager.OPSTR_GET_USAGE_STATS,
                    Process.myUid(),
                    ctx.getPackageName()
            );
        } else {
            mode = appOps.checkOpNoThrow(
                    AppOpsManager.OPSTR_GET_USAGE_STATS,
                    Process.myUid(),
                    ctx.getPackageName()
            );
        }
        return mode == AppOpsManager.MODE_ALLOWED;
    }

    @PluginMethod
    public void hasUsagePermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", isUsageAccessGranted());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestUsagePermission(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void getTodayUsage(PluginCall call) {
        if (!isUsageAccessGranted()) {
            call.reject("Usage Access permission not granted");
            return;
        }

        Context ctx = getContext();
        UsageStatsManager usm = (UsageStatsManager) ctx.getSystemService(Context.USAGE_STATS_SERVICE);
        PackageManager pm = ctx.getPackageManager();

        Calendar cal = Calendar.getInstance();
        long endTime = cal.getTimeInMillis();
        cal.set(Calendar.HOUR_OF_DAY, 0);
        cal.set(Calendar.MINUTE, 0);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        long startTime = cal.getTimeInMillis();

        List<UsageStats> stats = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, startTime, endTime);
        Map<String, Long> totalsMs = new HashMap<>();

        if (stats != null) {
            for (UsageStats s : stats) {
                long fg = s.getTotalTimeInForeground();
                if (fg < 60_000L) continue; // skip < 1 min noise
                String pkg = s.getPackageName();
                totalsMs.put(pkg, totalsMs.getOrDefault(pkg, 0L) + fg);
            }
        }

        List<Map.Entry<String, Long>> sorted = new ArrayList<>(totalsMs.entrySet());
        sorted.sort((a, b) -> Long.compare(b.getValue(), a.getValue()));

        JSArray apps = new JSArray();
        int totalMinutes = 0;

        for (Map.Entry<String, Long> entry : sorted) {
            String pkg = entry.getKey();
            int mins = (int) Math.round(entry.getValue() / 60_000.0);
            if (mins <= 0) continue;

            String label = pkg;
            try {
                ApplicationInfo info = pm.getApplicationInfo(pkg, 0);
                CharSequence name = pm.getApplicationLabel(info);
                if (name != null) label = name.toString();
            } catch (PackageManager.NameNotFoundException ignored) {
            }

            JSObject appObj = new JSObject();
            appObj.put("appName", label);
            appObj.put("category", guessCategory(pkg, label));
            appObj.put("minutes", mins);
            appObj.put("opens", 0);
            apps.put(appObj);
            totalMinutes += mins;

            if (apps.length() >= 25) break;
        }

        String today = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
        JSObject result = new JSObject();
        result.put("date", today);
        result.put("totalMinutes", totalMinutes);
        result.put("unlocks", 0);
        result.put("apps", apps);
        call.resolve(result);
    }

    private String guessCategory(String pkg, String label) {
        String key = (pkg + " " + label).toLowerCase(Locale.US);
        if (key.contains("whatsapp") || key.contains("telegram") || key.contains("slack")
                || key.contains("teams") || key.contains("discord") || key.contains("mail")
                || key.contains("gmail") || key.contains("messages")) {
            return "Communication";
        }
        if (key.contains("chrome") || key.contains("firefox") || key.contains("brave")
                || key.contains("edge") || key.contains("browser")) {
            return "Browser";
        }
        if (key.contains("youtube") || key.contains("instagram") || key.contains("netflix")
                || key.contains("spotify") || key.contains("reddit") || key.contains("tiktok")
                || key.contains("twitter") || key.contains("facebook")) {
            return "Media";
        }
        if (key.contains("kindle") || key.contains("notion") || key.contains("duolingo")
                || key.contains("coursera") || key.contains("udemy")) {
            return "Study";
        }
        if (key.contains("game") || key.contains("clash") || key.contains("pubg")
                || key.contains("bgmi") || key.contains("minecraft")) {
            return "Gaming";
        }
        return "Other";
    }
}
