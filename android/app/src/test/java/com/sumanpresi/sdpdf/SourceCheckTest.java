package com.sumanpresi.sdpdf;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Which incoming links SD-PDF agrees to read: files other apps lend it, never file:// paths or its own storage. */
public class SourceCheckTest {
    private static final String PKG = "com.sumanpresi.sdpdf";

    @Test public void whatsAppFile() { assertTrue(OpenPdfActivity.acceptableSource("content", "com.whatsapp.provider.media", PKG)); }
    @Test public void downloadsFile() { assertTrue(OpenPdfActivity.acceptableSource("content", "com.android.providers.downloads.documents", PKG)); }
    @Test public void driveFile() { assertTrue(OpenPdfActivity.acceptableSource("content", "com.google.android.apps.docs.storage", PKG)); }
    @Test public void filePathRefused() { assertFalse(OpenPdfActivity.acceptableSource("file", null, PKG)); }
    @Test public void ownFilesRefused() { assertFalse(OpenPdfActivity.acceptableSource("content", PKG + ".files", PKG)); }
    @Test public void ownStartupProviderRefused() { assertFalse(OpenPdfActivity.acceptableSource("content", PKG + ".androidx-startup", PKG)); }
    @Test public void ownFilesHiddenInListRefused() { assertFalse(OpenPdfActivity.acceptableSource("content", "com.other.app;" + PKG + ".files", PKG)); }
    @Test public void caseDoesNotMatter() { assertFalse(OpenPdfActivity.acceptableSource("CONTENT", "COM.SUMANPRESI.SDPDF.FILES", PKG)); }
    @Test public void similarNameAllowed() { assertTrue(OpenPdfActivity.acceptableSource("content", "com.sumanpresi.sdpdfviewer.files", PKG)); }
    @Test public void noAuthorityRefused() { assertFalse(OpenPdfActivity.acceptableSource("content", "", PKG)); }
}
