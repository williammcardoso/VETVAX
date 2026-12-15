// Atendimento vindo do balcão (VetFlow): o botão "Atendido · VetVAX" abre
// /vaccinations/new#fone=...&nome=...&vacina=... Os dados vêm depois do "#"
// de propósito: essa parte do endereço o navegador não manda ao servidor.
import { normalizeSearchText } from "@/lib/search";

export type CounterBooking = { phone: string; name: string; vaccines: string[] };

export type CounterTutor = { id: string; name: string; phone1: string | null; phone2: string | null; neighborhood: string | null };

const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");

export function parseCounterBooking(hash: string): CounterBooking | null {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const phone = digits(p.get("fone")).slice(0, 13);
  const name = (p.get("nome") ?? "").trim().slice(0, 120);
  if (!phone && !name) return null;
  return { phone, name, vaccines: p.getAll("vacina").map((v) => v.trim()).filter(Boolean).slice(0, 10) };
}

/** Sem o 55 e separando o DDD; compara só os 8 últimos, com ou sem o 9 na frente. */
function phoneParts(raw: string | null | undefined) {
  let d = digits(raw);
  if (d.length > 11 && d.startsWith("55")) d = d.slice(2);
  if (d.length < 8) return null;
  return { ddd: d.length >= 10 ? d.slice(0, 2) : "", last8: d.slice(-8) };
}

/** Cadastro antigo sem DDD vale pelos 8 últimos números. */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = phoneParts(a);
  const y = phoneParts(b);
  if (!x || !y || x.last8 !== y.last8) return false;
  return !x.ddd || !y.ddd || x.ddd === y.ddd;
}

const nameWords = (s: string) => normalizeSearchText(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2);

/** Todas as palavras do nome anotado no balcão estão no nome do cadastro. */
export function sameName(tutorName: string, typed: string): boolean {
  const have = nameWords(tutorName);
  const want = nameWords(typed);
  return want.length > 0 && want.every((w) => have.includes(w));
}

/**
 * Filtro "ilike" da maior palavra do nome, sem depender de acento: o banco não
 * ignora acento, então vogal, "c" e "n" viram "_" (qualquer letra).
 */
export function nameFilter(typed: string): string | null {
  const longest = nameWords(typed).sort((a, b) => b.length - a.length)[0];
  return longest ? `%${longest.replace(/[aeioucn]/g, "_")}%` : null;
}

const shiftDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * O lembrete que trouxe o cliente: o mais recente já vencido ou que vence em
 * até 30 dias. Reforço do ano que vem e lembrete esquecido há mais de um ano
 * ficam de fora.
 */
export function pickDueReminder<T extends { due_date: string }>(reminders: T[], today: string): T | null {
  const from = shiftDays(today, -365);
  const until = shiftDays(today, 30);
  return (
    reminders
      .filter((r) => r.due_date >= from && r.due_date <= until)
      .sort((a, b) => b.due_date.localeCompare(a.due_date))[0] ?? null
  );
}
