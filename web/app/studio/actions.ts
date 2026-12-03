"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { passwordMatches, SESSION_DAYS, safeNext, STUDIO_COOKIE, studioSessionValue } from "@/lib/auth.ts";

export async function studioLogin(formData: FormData) {
  const next = safeNext(String(formData.get("next") ?? "/studio"));
  const given = String(formData.get("password") ?? "");
  const password = process.env.STUDIO_PASSWORD;
  if (!passwordMatches(given, password)) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const sep = next.includes("?") ? "&" : "?";
    redirect(`${next}${sep}studio_error=1`);
  }
  (await cookies()).set(STUDIO_COOKIE, studioSessionValue(password as string), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 3600,
  });
  redirect(next);
}
