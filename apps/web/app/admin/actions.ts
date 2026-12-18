"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@hellborn/database";
import { loadWebEnv, verifySession } from "@hellborn/shared";
import { revalidatePath } from "next/cache";

async function adminContext(permission?: string) {
  const env = loadWebEnv();
  const jar = await cookies();
  const session = verifySession(jar.get("hb_session")?.value, env.SESSION_SECRET);
  if (!session) redirect("/launch");
  const user = await prisma.user.findUnique({ where: { id: session.uid }, include: { admin: true } });
  if (!user || user.telegramId !== session.tg || user.status !== "ACTIVE") redirect("/launch");
  const owner = user.telegramId === env.OWNER_ID;
  if (!owner && !user.admin) throw new Error("Administrator access required.");
  if (!owner && permission && !user.admin!.permissions.includes(permission)) throw new Error("Your administrator role does not include this permission.");
  return { user, owner };
}
async function safeOrigin() {
  const h = await headers();
  const origin = h.get("origin");
  const host = h.get("x-forwarded-host") || h.get("host");
  if (!origin || !host || new URL(origin).host !== host) throw new Error("Invalid request origin.");
}
export async function setFileVisibility(form: FormData) {
  await safeOrigin(); await adminContext("FILES");
  const id = String(form.get("id") || "");
  const published = String(form.get("published")) === "true";
  if (!id) throw new Error("Missing file id.");
  await prisma.file.update({ where: { id }, data: { isPublished: published } });
  revalidatePath("/admin"); revalidatePath("/dashboard");
}
export async function setUserStatus(form: FormData) {
  await safeOrigin(); const { user, owner } = await adminContext();
  const telegramId = String(form.get("telegramId") || "");
  const status = String(form.get("status") || "");
  if (!owner) throw new Error("Only the owner can change member status.");
  if (!telegramId || !["ACTIVE","SUSPENDED","BANNED","TERMINATED"].includes(status)) throw new Error("Invalid user update.");
  if (telegramId === user.telegramId) throw new Error("You cannot change your own account status here.");
  await prisma.user.update({ where: { telegramId }, data: { status: status as any, statusReason: "Updated from web admin", statusChangedAt: new Date(), statusChangedBy: user.telegramId } });
  revalidatePath("/admin");
}
export async function setRequestStatus(form: FormData) {
  await safeOrigin(); await adminContext("REQUESTS");
  const id = String(form.get("id") || "");
  const status = String(form.get("status") || "");
  if (!id || !["OPEN","FULFILLED","CANCELLED","REMOVED"].includes(status)) throw new Error("Invalid request update.");
  await prisma.fileRequest.update({ where: { id }, data: { status: status as any, closedAt: status === "OPEN" ? null : new Date() } });
  revalidatePath("/admin");
}
export async function setGroupEnabled(form: FormData) {
  await safeOrigin(); await adminContext("GROUPS");
  const id = String(form.get("id") || "");
  const enabled = String(form.get("enabled")) === "true";
  if (!id) throw new Error("Missing group id.");
  await prisma.telegramGroup.update({ where: { id }, data: { enabled } });
  revalidatePath("/admin");
}
export async function setGateActive(form: FormData) {
  await safeOrigin(); await adminContext("GATES");
  const id = String(form.get("id") || "");
  const active = String(form.get("active")) === "true";
  if (!id) throw new Error("Missing gate id.");
  await prisma.joinGate.update({ where: { id }, data: { isActive: active } });
  revalidatePath("/admin");
}
