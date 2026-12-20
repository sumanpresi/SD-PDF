package com.sumanpresi.sdpdf;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Log;

import androidx.browser.customtabs.CustomTabsClient;
import androidx.core.content.FileProvider;


import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;

/**
 * Receives "Open with SD-PDF" (ACTION_VIEW) and "Share to SD-PDF" (ACTION_SEND / SEND_MULTIPLE)
 * for PDFs and pictures from My Files, Gmail, WhatsApp, Drive…
 * Copies each file into SD-PDF's own cache and hands the copies to Chrome as files to open
 * (file handling), so each file opens as a tab in SD-PDF.
 *
 * The copy matters: WhatsApp and Gmail only lend their file to the app they hand it to, and
 * the loan ends when that screen closes. Passed straight on, Chrome could not read the file
 * any more, so SD-PDF opened without it.
 */
public class OpenPdfActivity extends Activity {

    private static final String TAG = "SdPdfOpen";

    private String getCallingPackageSafe() {
        try { Uri r = getReferrer(); return r == null ? "?" : r.getHost(); } catch (RuntimeException e) { return "?"; }
    }

    /** Largest single file and largest batch SD-PDF copies in (phones struggle well before this). */
    private static final long MAX_FILE = 300L * 1024 * 1024;
    private static final long MAX_BATCH = 600L * 1024 * 1024;
    /** Free space always left on the phone after copying, so the copy itself never fills storage. */
    private static final long KEEP_FREE = 100L * 1024 * 1024;

    /** Why a file could not be brought in; shown to the person by file name. */
    private static final class ImportProblem extends Exception {
        ImportProblem(String why) { super(why); }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        final Intent in = getIntent();
        final ArrayList<Uri> sources = new ArrayList<>();
        if (in != null && in.getData() != null) sources.add(in.getData());
        if (in != null) addStreams(in, sources);
        if (in != null && in.getClipData() != null) {
            ClipData cd = in.getClipData();
            for (int i = 0; i < cd.getItemCount(); i++) {
                Uri u = cd.getItemAt(i).getUri();
                if (u != null && !sources.contains(u)) sources.add(u);
            }
        }
        // Only files another app lends us (content://). A file:// path or a link back into SD-PDF's
        // own storage could make SD-PDF read its private files on another app's behalf.
        for (int i = sources.size() - 1; i >= 0; i--) {
            Uri u = sources.get(i);
            if (!acceptableSource(u.getScheme(), u.getAuthority(), getPackageName())) {
                Log.w(TAG, "ignored a " + u.getScheme() + " link");
                sources.remove(i);
            }
        }
        // Diagnostics (adb logcat -s SdPdfOpen): what arrived, without file contents or full paths.
        Log.i(TAG, "intent action=" + (in == null ? null : in.getAction()) + " type=" + (in == null ? null : in.getType())
                + " uris=" + sources.size() + " from=" + getCallingPackageSafe());
        if (sources.isEmpty()) { openApp(null); return; }

        // Wake Chrome now, while the file is being copied, so SD-PDF's page starts loading sooner.
        warmUpChrome();

        new Thread(() -> {
            ArrayList<Uri> copies = new ArrayList<>();
            ArrayList<String> failed = new ArrayList<>();
            File dir = new File(getCacheDir(), "shared");
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
            cleanOld(dir);
            long batch = 0;
            for (Uri src : sources) {
                String shown = shownName(src);
                File out = null;
                try {
                    long size = knownSize(src);
                    if (size > MAX_FILE) throw new ImportProblem("too large (over 300 MB)");
                    if (size > 0 && batch + size > MAX_BATCH) throw new ImportProblem("the files together are over 600 MB");
                    if (size > 0 && dir.getUsableSpace() < size + KEEP_FREE) throw new ImportProblem("not enough free space on the phone");
                    out = new File(dir, System.currentTimeMillis() + "_" + copies.size() + ".part");
                    long copied = copy(src, out, dir, MAX_BATCH - batch);
                    batch += copied;
                    Kind kind = Kind.sniff(out);
                    if (kind == null) throw new ImportProblem("not a PDF or a picture SD-PDF can open");
                    if (kind.convertToJpeg) {
                        File jpg = new File(dir, System.currentTimeMillis() + "_" + copies.size() + ".jpg.part");
                        if (!toJpeg(out, jpg)) { jpg.delete(); throw new ImportProblem(kind.label + " pictures can't be opened on this phone"); }
                        //noinspection ResultOfMethodCallIgnored
                        out.delete();
                        out = jpg;
                        kind = Kind.JPEG;
                    }
                    File done = new File(dir, System.currentTimeMillis() + "_" + safeName(withExtension(shown, kind.ext)));
                    if (!out.renameTo(done)) throw new ImportProblem("could not be saved");
                    out = null;
                    copies.add(FileProvider.getUriForFile(this, getPackageName() + ".files", done));
                    Log.i(TAG, "copied " + kind + " " + done.length() + " B");
                } catch (ImportProblem e) {
                    Log.w(TAG, "refused: " + e.getMessage());
                    failed.add(shown + ": " + e.getMessage());
                } catch (Exception e) {
                    Log.w(TAG, "copy failed", e);
                    failed.add(shown + ": " + (dir.getUsableSpace() < KEEP_FREE
                            ? "not enough free space on the phone" : "could not be read"));
                } finally {
                    //noinspection ResultOfMethodCallIgnored
                    if (out != null) out.delete();   // never leave a half-copied file behind
                }
            }
            runOnUiThread(() -> finishImport(copies, failed, sources.size()));
        }).start();
    }

    /** Starts Chrome's browser process in the background (no window). Harmless if it is running. */
    private void warmUpChrome() {
        for (String pkg : new String[]{"com.android.chrome", "com.chrome.beta"}) {
            try {
                if (CustomTabsClient.connectAndInitialize(getApplicationContext(), pkg)) return;
            } catch (RuntimeException ignored) { }
        }
    }

    /** All copied: open them. Some failed: say which, then open the rest. All failed: say why. */
    private void finishImport(ArrayList<Uri> copies, ArrayList<String> failed, int total) {
        if (isFinishing() || isDestroyed()) return;
        if (failed.isEmpty()) { openApp(copies); return; }
        StringBuilder msg = new StringBuilder();
        for (String f : failed) msg.append("\u2022 ").append(f).append('\n');
        AlertDialog.Builder b = new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Light_Dialog_Alert)
                .setCancelable(false);
        if (copies.isEmpty()) {
            b.setTitle(total == 1 ? "SD-PDF could not open this file" : "SD-PDF could not open these files")
                    .setMessage(msg.toString().trim())
                    .setPositiveButton("OK", (d, w) -> finish());
        } else {
            b.setTitle(failed.size() + " of " + total + " files could not be opened")
                    .setMessage(msg.toString().trim() + "\n\nOpen the other " + copies.size()
                            + (copies.size() == 1 ? " file?" : " files?"))
                    .setPositiveButton("Open " + copies.size(), (d, w) -> openApp(copies))
                    .setNegativeButton("Cancel", (d, w) -> finish());
        }
        b.show();
    }

    /** Copies src into out, stopping (and failing) past the size limits or when storage runs low. */
    private long copy(Uri src, File out, File dir, long batchLeft) throws Exception {
        long total = 0;
        try (InputStream is = getContentResolver().openInputStream(src);
             OutputStream os = new FileOutputStream(out)) {
            if (is == null) throw new ImportProblem("could not be read");
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = is.read(buf)) > 0) {
                total += n;
                if (total > MAX_FILE) throw new ImportProblem("too large (over 300 MB)");
                if (total > batchLeft) throw new ImportProblem("the files together are over 600 MB");
                if ((total & 0xFFFFFF) < n && dir.getUsableSpace() < KEEP_FREE)   // check about every 16 MB
                    throw new ImportProblem("not enough free space on the phone");
                os.write(buf, 0, n);
            }
        }
        if (total == 0) throw new ImportProblem("the file is empty");
        return total;
    }

    /** Removes copies older than a day and any half-written leftovers. */
    private static void cleanOld(File dir) {
        File[] old = dir.listFiles();
        if (old == null) return;
        long now = System.currentTimeMillis();
        for (File f : old) {
            boolean stale = now - f.lastModified() > 86_400_000L;
            boolean partial = f.getName().endsWith(".part") && now - f.lastModified() > 600_000L;
            //noinspection ResultOfMethodCallIgnored
            if (stale || partial) f.delete();
        }
    }

    /** HEIC/HEIF photos (Samsung and iPhone cameras) become JPEGs, which the web app can read. */
    private static boolean toJpeg(File in, File out) {
        try {
            Bitmap bmp = BitmapFactory.decodeFile(in.getPath());
            if (bmp == null) return false;
            try (OutputStream os = new FileOutputStream(out)) {
                return bmp.compress(Bitmap.CompressFormat.JPEG, 92, os);
            } finally {
                bmp.recycle();
            }
        } catch (Throwable t) {   // includes OutOfMemoryError on very large photos
            return false;
        }
    }

    /** What a file really is, read from its first bytes rather than trusting its name or label. */
    enum Kind {
        PDF(".pdf", "application/pdf", "PDF", false),
        JPEG(".jpg", "image/jpeg", "JPEG", false),
        PNG(".png", "image/png", "PNG", false),
        GIF(".gif", "image/gif", "GIF", false),
        WEBP(".webp", "image/webp", "WebP", false),
        BMP(".bmp", "image/bmp", "BMP", false),
        AVIF(".avif", "image/avif", "AVIF", false),
        HEIF(".heic", "image/heic", "HEIC", true);

        final String ext, mime, label;
        final boolean convertToJpeg;
        Kind(String ext, String mime, String label, boolean convertToJpeg) {
            this.ext = ext; this.mime = mime; this.label = label; this.convertToJpeg = convertToJpeg;
        }

        static Kind sniff(File f) {
            byte[] h = new byte[1024];
            int n;
            try (InputStream is = new java.io.FileInputStream(f)) { n = is.read(h); } catch (Exception e) { return null; }
            if (n < 4) return null;
            int b0 = h[0] & 0xFF, b1 = h[1] & 0xFF, b2 = h[2] & 0xFF, b3 = h[3] & 0xFF;
            if (b0 == 0xFF && b1 == 0xD8 && b2 == 0xFF) return JPEG;
            if (b0 == 0x89 && b1 == 'P' && b2 == 'N' && b3 == 'G') return PNG;
            if (b0 == 'G' && b1 == 'I' && b2 == 'F' && b3 == '8') return GIF;
            if (b0 == 'B' && b1 == 'M' && n >= 14) return BMP;
            if (n >= 12 && b0 == 'R' && b1 == 'I' && b2 == 'F' && b3 == 'F'
                    && h[8] == 'W' && h[9] == 'E' && h[10] == 'B' && h[11] == 'P') return WEBP;
            if (n >= 12 && h[4] == 'f' && h[5] == 't' && h[6] == 'y' && h[7] == 'p') {
                String brand = new String(h, 8, 4, java.nio.charset.StandardCharsets.US_ASCII);
                if (brand.equals("avif") || brand.equals("avis")) return AVIF;
                if (brand.startsWith("hei") || brand.startsWith("hev") || brand.equals("mif1") || brand.equals("msf1")) return HEIF;
            }
            // Some PDFs carry a few junk bytes before the header; readers accept up to 1 KB.
            for (int i = 0; i + 4 < n; i++) if (h[i] == '%' && h[i + 1] == 'P' && h[i + 2] == 'D' && h[i + 3] == 'F' && h[i + 4] == '-') return PDF;
            return null;   // TIFF, Word files, videos… are refused with a clear message
        }
    }

    private String shownName(Uri uri) {
        String name = null;
        if ("content".equals(uri.getScheme())) {
            try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) name = c.getString(0);
            } catch (Exception ignored) { }
        }
        if (name == null) name = uri.getLastPathSegment();
        return (name == null || name.isEmpty()) ? "file" : name;
    }

    private long knownSize(Uri uri) {
        if (!"content".equals(uri.getScheme())) return -1;
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getLong(0);
        } catch (Exception ignored) { }
        return -1;
    }

    /** The copy's extension sets the type the web app receives, so it always matches the content. */
    private static String withExtension(String name, String ext) {
        String base = name;
        int dot = name.lastIndexOf('.');
        if (dot > 0 && name.length() - dot <= 6) base = name.substring(0, dot);
        return base + ext;
    }

    private void openApp(ArrayList<Uri> files) {
        Intent out;
        if (files != null && !files.isEmpty()) {
            // Hand the copies to Chrome as files to open (see OpenFileTwaActivity).
            out = new Intent(this, OpenFileTwaActivity.class);
            out.putParcelableArrayListExtra(OpenFileTwaActivity.EXTRA_FILES, files);
            ClipData clip = ClipData.newRawUri("file", files.get(0));
            for (int i = 1; i < files.size(); i++) clip.addItem(new ClipData.Item(files.get(i)));
            out.setClipData(clip);
            out.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } else {
            out = new Intent(this, SdPdfLauncherActivity.class);
        }
        // SD-PDF's own task straight away (as the launcher icon does), instead of inside WhatsApp.
        out.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(out);
        finish();
    }

    /** Files attached to a Share (EXTRA_STREAM: one Uri for SEND, a list for SEND_MULTIPLE). */
    @SuppressWarnings("deprecation")
    private static void addStreams(Intent in, ArrayList<Uri> sources) {
        try {
            if (Intent.ACTION_SEND.equals(in.getAction())) {
                Object one = in.getParcelableExtra(Intent.EXTRA_STREAM);
                if (one instanceof Uri && !sources.contains(one)) sources.add((Uri) one);
            } else if (Intent.ACTION_SEND_MULTIPLE.equals(in.getAction())) {
                ArrayList<Uri> many = in.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (many != null) for (Uri u : many) if (u != null && !sources.contains(u)) sources.add(u);
            }
        } catch (RuntimeException ignored) { }
    }

    /** True for a file lent by another app (content://), false for file:// paths and SD-PDF's own files. */
    static boolean acceptableSource(String scheme, String authority, String ownPackage) {
        if (!"content".equalsIgnoreCase(scheme) || authority == null || authority.isEmpty()) return false;
        String a = authority.toLowerCase(java.util.Locale.ROOT), own = ownPackage.toLowerCase(java.util.Locale.ROOT);
        for (String part : a.split(";")) if (part.equals(own) || part.startsWith(own + ".")) return false;
        return true;
    }

    private static String safeName(String n) {
        String s = n.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        return s.length() > 120 ? s.substring(s.length() - 120) : s;
    }
}
