import { NextRequest, NextResponse } from "next/server";
import { spawnSync } from "child_process";
import { createDeployment, listDeployments } from "@/lib/runtime-engine";
import { ServerType } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function detectPython(): boolean {
  try {
    if (process.platform === "win32") {
      return spawnSync("where", ["python"], { stdio: "ignore" }).status === 0;
    }
    return (
      spawnSync("which", ["python3"], { stdio: "ignore" }).status === 0 ||
      spawnSync("which", ["python"], { stdio: "ignore" }).status === 0
    );
  } catch {
    return false;
  }
}

export async function GET() {
  try {
    const deployments = listDeployments();
    return NextResponse.json({
      deployments,
      runtimeInfo: {
        serverless: Boolean(process.env.VERCEL),
        hasPython: detectPython(),
        platform: process.platform,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to list deployments";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const name = String(body.name || "").trim();
    if (!name) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }
    const created = createDeployment({
      name,
      type: (body.type as ServerType) || "app",
      runtime: String(body.runtime || "Node.js 22"),
      ramMB: Number(body.ramMB) || 512,
      cpuPercent: Number(body.cpuPercent) || 50,
      storageGB: Number(body.storageGB) || 5,
      startupCmd: body.startupCmd ? String(body.startupCmd) : undefined,
    });
    return NextResponse.json({ deployment: created }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to create deployment";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
