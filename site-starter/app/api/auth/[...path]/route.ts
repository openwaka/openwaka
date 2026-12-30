import { auth } from "@/lib/auth";
import { hostCookies } from "@/lib/auth-cookies";

const handlers = auth.handler();
export const GET = hostCookies(handlers.GET);
export const POST = hostCookies(handlers.POST);
export const PUT = hostCookies(handlers.PUT);
export const PATCH = hostCookies(handlers.PATCH);
export const DELETE = hostCookies(handlers.DELETE);
