import { NextRequest, NextResponse } from "next/server";
import {
  createFolder,
  deleteFileOrFolder,
  importEnvFromFile,
  listFiles,
  readFileContent,
  writeFileContent,
} from "@/lib/runtime-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await ctx.params;
    const { searchParams } = new URL(req.url);
    const filePath = searchParams.get("file");
    const subPath = searchParams.get("path") || "";

    if (filePath) {
      const file = readFileContent(id, filePath);
      return NextResponse.json({ file });
    }

    const files = listFiles(id, subPath);
    return NextResponse.json({ path: subPath, files });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to read files";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await ctx.params;
    const contentType = req.headers.get("content-type") || "";

    // Real file & full project folder upload via multipart/form-data
    if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      const targetDir = String(form.get("path") || "")
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "");
      const fileEntries = form.getAll("files");
      const relEntries = form.getAll("relPaths");
      const uploaded: string[] = [];
      let envImported = 0;

      for (let i = 0; i < fileEntries.length; i++) {
        const val = fileEntries[i];
        if (!(val instanceof File)) continue;
        const rawRel =
          typeof relEntries[i] === "string" && String(relEntries[i]).trim()
            ? String(relEntries[i])
            : val.name;
        const cleanRel = rawRel
          .replace(/\\/g, "/")
          .split("/")
          .filter((seg) => seg && seg !== "." && seg !== "..")
          .join("/");
        if (!cleanRel) continue;

        const buf = Buffer.from(await val.arrayBuffer());
        const rel = targetDir ? `${targetDir}/${cleanRel}` : cleanRel;
        writeFileContent(id, rel, buf);
        uploaded.push(rel);

        // Auto-import root .env file into Environment Variables tab
        if (rel === ".env") {
          const imported = importEnvFromFile(id, buf.toString("utf8"));
          envImported += imported.importedCount;
        }
      }
      return NextResponse.json({
        ok: true,
        uploaded,
        count: uploaded.length,
        envImported,
      });
    }

    // JSON actions: write file or mkdir
    const body = await req.json();
    const action = String(body.action || "write");
    const relPath = String(body.path || "").trim();
    if (!relPath) {
      return NextResponse.json({ error: "Path is required" }, { status: 400 });
    }

    let envImported = 0;
    if (action === "mkdir") {
      createFolder(id, relPath);
    } else {
      const content = String(body.content ?? "");
      writeFileContent(id, relPath, content);
      if (relPath.replace(/\\/g, "/").replace(/^\/+/, "") === ".env") {
        envImported = importEnvFromFile(id, content).importedCount;
      }
    }
    return NextResponse.json({ ok: true, path: relPath, envImported });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "File operation failed";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await ctx.params;
    const { searchParams } = new URL(req.url);
    const relPath = searchParams.get("path") || "";
    if (!relPath) {
      return NextResponse.json({ error: "Path is required" }, { status: 400 });
    }
    deleteFileOrFolder(id, relPath);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Delete failed";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
