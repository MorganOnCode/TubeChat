import { NextRequest } from "next/server";
import { saveAnswer } from "@/lib/db";
import { sanitizeSources } from "@/lib/request-guards";
import { SHARE_CLIENT_RULES, clientKey, limiter } from "@/lib/rate-limit";

/** Persist an Ask result for a shareable /a/{id} permalink. */
export async function POST(request: NextRequest) {
  try {
    const { question, answer, sources } = await request.json();
    if (!question || !answer || typeof question !== "string" || typeof answer !== "string") {
      return Response.json({ error: "Missing question or answer" }, { status: 400 });
    }
    if (!limiter.take(`share:${clientKey(request.headers)}`, SHARE_CLIENT_RULES)) {
      return Response.json({ error: "Too many shared answers, try again later" }, { status: 429 });
    }
    const id = await saveAnswer(
      question.slice(0, 1000),
      answer.slice(0, 20000),
      sanitizeSources(sources),
    );
    return Response.json({ id });
  } catch (error) {
    console.error("Save answer failed:", error);
    return Response.json({ error: "Failed to save answer" }, { status: 500 });
  }
}
