import { useSyncExternalStore } from "react";
import english from "./en.json";

export type Language = "zh-CN" | "en";
const key = "sendp.language";
const listeners = new Set<() => void>();
const messages: Record<string, string> = english;

function readLanguage(): Language {
  try {
    return localStorage.getItem(key) === "en" ? "en" : "zh-CN";
  } catch {
    return "zh-CN";
  }
}

let language = readLanguage();
export const locale = () => language;

export function translate(message: string) {
  return language === "en" && Object.hasOwn(messages, message)
    ? messages[message]
    : message;
}

function updateDocument() {
  if (typeof document === "undefined") return;
  document.documentElement.lang = language;
  document.title = translate("SendP · 网络报文工作台");
}

updateDocument();

export function changeLanguage(next: Language) {
  language = next;
  try {
    localStorage.setItem(key, next);
  } catch {
    // Keep the current session usable when persistent storage is unavailable.
  }
  updateDocument();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLanguage() {
  return useSyncExternalStore(subscribe, locale, locale);
}
