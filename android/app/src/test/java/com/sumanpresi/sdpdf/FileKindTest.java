package com.sumanpresi.sdpdf;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

/** Regression tests for how incoming files are recognised: by their first bytes, never by the
 *  name or the type the sending app claims (WhatsApp often sends PDFs as octet-stream). */
public class FileKindTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();

    private File write(String name, byte[] bytes) throws Exception {
        File f = tmp.newFile(name);
        try (FileOutputStream o = new FileOutputStream(f)) { o.write(bytes); }
        return f;
    }

    private static byte[] b(int... v) { byte[] r = new byte[v.length]; for (int i = 0; i < v.length; i++) r[i] = (byte) v[i]; return r; }
    private static byte[] ascii(String s) { return s.getBytes(StandardCharsets.ISO_8859_1); }

    @Test public void pdf() throws Exception { assertEquals(OpenPdfActivity.Kind.PDF, OpenPdfActivity.Kind.sniff(write("a.bin", ascii("%PDF-1.7\n%âã\n1 0 obj")))); }
    @Test public void pdfWithJunkBeforeHeader() throws Exception { assertEquals(OpenPdfActivity.Kind.PDF, OpenPdfActivity.Kind.sniff(write("b", ascii("\r\n\r\njunk%PDF-1.4\n")))); }
    @Test public void pdfNamedJpg() throws Exception { assertEquals(OpenPdfActivity.Kind.PDF, OpenPdfActivity.Kind.sniff(write("photo.jpg", ascii("%PDF-1.5\n")))); }
    @Test public void jpeg() throws Exception { assertEquals(OpenPdfActivity.Kind.JPEG, OpenPdfActivity.Kind.sniff(write("c", b(0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10)))); }
    @Test public void png() throws Exception { assertEquals(OpenPdfActivity.Kind.PNG, OpenPdfActivity.Kind.sniff(write("d", b(0x89, 'P', 'N', 'G', 0x0D, 0x0A)))); }
    @Test public void webp() throws Exception { assertEquals(OpenPdfActivity.Kind.WEBP, OpenPdfActivity.Kind.sniff(write("e", ascii("RIFF\0\0\0\0WEBPVP8 ")))); }
    @Test public void heicIsConverted() throws Exception {
        OpenPdfActivity.Kind k = OpenPdfActivity.Kind.sniff(write("f", ascii("\0\0\0\u0018ftypheic\0\0\0\0")));
        assertEquals(OpenPdfActivity.Kind.HEIF, k);
        assertEquals(true, k.convertToJpeg);
    }
    @Test public void avif() throws Exception { assertEquals(OpenPdfActivity.Kind.AVIF, OpenPdfActivity.Kind.sniff(write("g", ascii("\0\0\0\u001cftypavif\0\0")))); }
    @Test public void tiffRefused() throws Exception { assertNull(OpenPdfActivity.Kind.sniff(write("h.tif", ascii("II*\0\u0008\0\0\0")))); }
    @Test public void wordRefused() throws Exception { assertNull(OpenPdfActivity.Kind.sniff(write("i.docx", ascii("PK\u0003\u0004word/document.xml")))); }
    @Test public void emptyRefused() throws Exception { assertNull(OpenPdfActivity.Kind.sniff(write("j", new byte[0]))); }
    @Test public void mimeTypesMatchExtensions() {
        for (OpenPdfActivity.Kind k : OpenPdfActivity.Kind.values()) {
            if (k == OpenPdfActivity.Kind.PDF) assertEquals("application/pdf", k.mime);
            else assertEquals(true, k.mime.startsWith("image/"));
        }
    }
}
