package com.sumanpresi.sdpdf;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

/**
 * Keeps SD-PDF awake for the few seconds it takes to send an opened file to the page. Without it,
 * Android may pause the app as soon as Chrome covers the screen, and a large PDF would stop
 * halfway. It does no work itself; it only shows a quiet "Opening file" notification while
 * OpenFileTwaActivity is sending, and stops when that screen closes (or after two minutes).
 */
public class TransferService extends Service {
    private static final String TAG = "SdPdfTransfer";
    private static final String CHANNEL = "open-file";
    private static final int ID = 7;

    static void start(Context c) {
        try {
            ContextCompat.startForegroundService(c, new Intent(c, TransferService.class));
        } catch (RuntimeException e) {
            Log.w(TAG, "could not start (the file is still sent, just without the keep-awake)", e);
        }
    }

    static void stop(Context c) {
        try { c.stopService(new Intent(c, TransferService.class)); } catch (RuntimeException ignored) { }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            Notification.Builder b;
            if (Build.VERSION.SDK_INT >= 26) {
                if (nm != null) nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Opening files", NotificationManager.IMPORTANCE_LOW));
                b = new Notification.Builder(this, CHANNEL);
            } else {
                b = new Notification.Builder(this);
            }
            Notification n = b.setSmallIcon(android.R.drawable.stat_sys_download)
                    .setContentTitle("Opening file in SD-PDF")
                    .setOngoing(true)
                    .build();
            ServiceCompat.startForeground(this, ID, n,
                    Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC : 0);
        } catch (RuntimeException e) {
            Log.w(TAG, "startForeground failed", e);
            stopSelf();
            return START_NOT_STICKY;
        }
        // Never linger: stop on its own after two minutes even if nothing stops it.
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(this::stopSelf, 120_000);
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
