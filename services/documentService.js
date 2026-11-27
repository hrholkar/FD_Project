const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");
const { PDFParse } = require("pdf-parse");
const mammoth = require("mammoth");

const ALLOWED_SYLLABUS_EXTS = new Set([".pdf", ".docx", ".txt"]);
const ALLOWED_SYLLABUS_MIMES = new Set([
  "application/pdf",
  "application/x-pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
]);

const ALLOWED_RESUME_EXTS = new Set([".pdf", ".docx"]);
const ALLOWED_RESUME_MIMES = new Set([
  "application/pdf",
  "application/x-pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, os.tmpdir());
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    cb(null, `learnsmart-${crypto.randomUUID()}${ext}`);
  },
});

function buildUploadMiddleware({ allowedExts, allowedMimes, fieldName }) {
  const uploader = multer({
    storage,
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || "").toLowerCase();
      const mime = (file.mimetype || "").toLowerCase();
      const mimeOk = allowedMimes.has(mime) || mime === "application/octet-stream";
      if (!allowedExts.has(ext) || !mimeOk) {
        const err = new Error(
          `Unsupported file type (${ext || mime}). Allowed formats: ${Array.from(allowedExts).join(", ")}`
        );
        err.status = 400;
        return cb(err);
      }
      return cb(null, true);
    },
  }).single(fieldName);

  return (req, res, next) => {
    uploader(req, res, (err) => {
      if (!err) return next();
      if (err.code === "LIMIT_FILE_SIZE") {
        const sizeErr = new Error("Uploaded file exceeds the 5 MB size limit.");
        sizeErr.status = 400;
        sizeErr.code = "FILE_TOO_LARGE";
        return next(sizeErr);
      }
      if (!err.status) err.status = 400;
      return next(err);
    });
  };
}

const uploadSyllabus = buildUploadMiddleware({
  allowedExts: ALLOWED_SYLLABUS_EXTS,
  allowedMimes: ALLOWED_SYLLABUS_MIMES,
  fieldName: "syllabusFile",
});

const uploadResume = buildUploadMiddleware({
  allowedExts: ALLOWED_RESUME_EXTS,
  allowedMimes: ALLOWED_RESUME_MIMES,
  fieldName: "resumeFile",
});

function cleanPdfText(raw) {
  return String(raw || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n*--\s*\d+\s+of\s+\d+\s*--\n*/gi, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function parsePdfBuffer(dataBuffer) {
  if (!Buffer.isBuffer(dataBuffer) || dataBuffer.length === 0) {
    const emptyErr = new Error("The uploaded PDF file is empty.");
    emptyErr.status = 400;
    emptyErr.code = "EMPTY_PDF";
    throw emptyErr;
  }

  const header = dataBuffer.subarray(0, 8).toString("latin1");
  if (!header.includes("%PDF-")) {
    const invalidErr = new Error("The uploaded file is not a valid PDF document.");
    invalidErr.status = 400;
    invalidErr.code = "INVALID_PDF";
    throw invalidErr;
  }

  const parser = new PDFParse({ data: dataBuffer });
  try {
    const pdfData = await parser.getText();
    return cleanPdfText(pdfData?.text || "");
  } catch (err) {
    const name = String(err?.name || "");
    const msg = String(err?.message || "");
    if (name === "PasswordException" || /password|encrypted/i.test(msg)) {
      const pwErr = new Error("This PDF is password-protected or encrypted. Please upload an unlocked PDF.");
      pwErr.status = 422;
      pwErr.code = "ENCRYPTED_PDF";
      throw pwErr;
    }
    if (
      name === "InvalidPDFException" ||
      name === "FormatError" ||
      /invalid pdf|corrupt|xref|stream|formaterror/i.test(msg)
    ) {
      const badPdfErr = new Error("Unable to read this PDF file because it appears corrupted or malformed.");
      badPdfErr.status = 422;
      badPdfErr.code = "CORRUPT_PDF";
      throw badPdfErr;
    }
    const genErr = new Error("Failed to extract text from the uploaded PDF. Please try another PDF or DOCX file.");
    genErr.status = 422;
    genErr.code = "PDF_PARSE_ERROR";
    throw genErr;
  } finally {
    await parser.destroy().catch(() => {});
  }
}

async function cleanupUploadedFile(file) {
  if (file?.path) {
    await fs.promises.unlink(file.path).catch(() => {});
  }
}

async function extractTextFromUploadedFile(file) {
  if (!file || !file.path) {
    const err = new Error("No file was uploaded.");
    err.status = 400;
    throw err;
  }

  const ext = path.extname(file.originalname || "").toLowerCase();
  try {
    let extracted = "";
    if (ext === ".pdf") {
      const dataBuffer = await fs.promises.readFile(file.path);
      extracted = await parsePdfBuffer(dataBuffer);
      const compactChars = extracted.replace(/\s+/g, "").length;
      if (compactChars < 50) {
        const ocrErr = new Error(
          "This PDF appears to be scanned or image-based (no selectable text found). Please upload a text-based PDF, a DOCX file, or paste your project/resume summary below."
        );
        ocrErr.code = "SCANNED_PDF_OCR_NEEDED";
        ocrErr.status = 422;
        throw ocrErr;
      }
    } else if (ext === ".docx") {
      try {
        const result = await mammoth.extractRawText({ path: file.path });
        extracted = String(result?.value || "").trim();
      } catch (_) {
        const badDocx = new Error("Unable to read this DOCX document. Please verify the file is not corrupted.");
        badDocx.status = 422;
        badDocx.code = "CORRUPT_DOCX";
        throw badDocx;
      }
    } else if (ext === ".txt") {
      extracted = (await fs.promises.readFile(file.path, "utf8")).trim();
    } else {
      const badErr = new Error("Unsupported file extension.");
      badErr.status = 400;
      throw badErr;
    }

    if (!extracted || extracted.replace(/\s+/g, "").length < 30) {
      const emptyErr = new Error("The uploaded document did not contain enough readable text (minimum 30 characters).");
      emptyErr.status = 422;
      throw emptyErr;
    }

    return extracted;
  } finally {
    await cleanupUploadedFile(file);
  }
}

function chunkText(text, maxChunkSize = 9000) {
  const clean = String(text || "").replace(/\r\n/g, "\n").trim();
  if (clean.length <= maxChunkSize) return [clean];

  const chunks = [];
  let cursor = 0;
  while (cursor < clean.length) {
    let end = Math.min(cursor + maxChunkSize, clean.length);
    if (end < clean.length) {
      const lastNewline = clean.lastIndexOf("\n", end);
      if (lastNewline > cursor + maxChunkSize * 0.6) {
        end = lastNewline;
      }
    }
    chunks.push(clean.slice(cursor, end).trim());
    cursor = end;
  }
  return chunks.filter(Boolean);
}

module.exports = {
  uploadSyllabus,
  uploadResume,
  extractTextFromUploadedFile,
  cleanupUploadedFile,
  parsePdfBuffer,
  chunkText,
};
