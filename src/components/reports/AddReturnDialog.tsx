import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/components/auth/AuthProvider";
import { dayjs, formatDateBr } from "@/lib/datetime";
import { toast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { VaccinationReportRow } from "@/components/reports/VaccinationsReportTable";

const SHORTCUTS = [
  { label: "+21 dias", amount: 21, unit: "day", note: "" },
  { label: "+1 mês", amount: 1, unit: "month", note: "" },
  { label: "+6 meses", amount: 6, unit: "month", note: "" },
  { label: "+1 ano", amount: 1, unit: "year", note: "Dose anual" },
] as const;

type Choice = { checked: boolean; quantity: number };

function categoryToType(category: string) {
  return category === "vaccine" ? "vacina" : category === "medication" ? "medicação" : "outro";
}

/** Agenda um retorno que ficou faltando em uma aplicação já registrada, sem refazer o registro. */
export default function AddReturnDialog({
  row,
  onOpenChange,
  onSaved,
}: {
  row: VaccinationReportRow | null;
  onOpenChange: (v: boolean) => void;
  onSaved: () => Promise<void> | void;
}) {
  const { profile } = useAuth();
  const [dueDate, setDueDate] = useState("");
  const [dueTime, setDueTime] = useState("");
  const [notes, setNotes] = useState("");
  const [choices, setChoices] = useState<Choice[]>([]);

  const activeReturns = (name: string) => (row?.reminders ?? []).filter((rem) => rem.status === "ATIVO" && rem.item_name === name);

  useEffect(() => {
    if (!row) return;
    setDueDate(dayjs(row.applied_date).add(1, "year").format("YYYY-MM-DD"));
    setDueTime("");
    setNotes("Dose anual");
    // Já vem marcado o que ainda não tem nenhum retorno pendente.
    setChoices(
      row.items.map((it) => ({
        checked: !row.reminders.some((rem) => rem.status === "ATIVO" && rem.item_name === it.name),
        quantity: it.quantity,
      })),
    );
  }, [row]);

  const setChoice = (index: number, patch: Partial<Choice>) => setChoices((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  const selected = choices.filter((c) => c.checked).length;

  const save = useMutation({
    mutationFn: async () => {
      if (!row) return;
      if (!dueDate) throw new Error("Informe a data do retorno.");
      if (!profile?.org_id) throw new Error("Sem organização no perfil.");

      const inserts = row.items.flatMap((it, i) =>
        choices[i]?.checked
          ? [
              {
                org_id: profile.org_id,
                branch_id: row.branch_id,
                tutor_id: row.tutor_id,
                pet_id: it.pet_id,
                due_date: dueDate,
                due_time: dueTime || null,
                reference_record_id: row.record_id,
                last_applied_at: row.applied_date,
                reminder_type: categoryToType(it.category),
                item_name: it.name,
                status: "ATIVO",
                notes: notes.trim() || null,
                quantity: Math.max(1, choices[i].quantity || 1),
              },
            ]
          : [],
      );
      if (inserts.length === 0) throw new Error("Marque ao menos um item.");

      const { error } = await supabase.from("reminders").insert(inserts);
      if (error) throw error;

      // "Próxima dose" da aplicação = a data de retorno mais próxima (mesma regra do registro).
      if (!row.next_due_date || dueDate < row.next_due_date) {
        await supabase.from("vaccination_records").update({ next_due_date: dueDate }).eq("id", row.record_id);
      }
    },
    onSuccess: async () => {
      toast({ title: "Retorno agendado", description: `Para ${formatDateBr(dueDate)}.` });
      await onSaved();
      onOpenChange(false);
    },
    onError: (e: unknown) => {
      const message = (e as { message?: string } | null)?.message;
      toast({ title: "Não foi possível agendar", description: message ?? "Tente novamente.", variant: "destructive" });
    },
  });

  return (
    <Dialog open={!!row} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto rounded-[14px]">
        <DialogHeader>
          <DialogTitle>Adicionar retorno{row ? ` — ${row.tutor_name}` : ""}</DialogTitle>
          <DialogDescription>{row ? `Aplicação de ${formatDateBr(row.applied_date)}. O registro não é alterado.` : ""}</DialogDescription>
        </DialogHeader>

        <div className="mt-2 grid gap-4">
          <div className="grid gap-2">
            <Label className="vetvax-label">Itens do retorno</Label>
            {row?.items.map((it, i) => {
              const pending = activeReturns(it.name);
              return (
                <div key={i} className="flex items-center gap-3 rounded-[12px] border border-vetvax-border-soft px-3 py-2">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0 accent-emerald-600"
                      checked={choices[i]?.checked ?? false}
                      onChange={(e) => setChoice(i, { checked: e.target.checked })}
                    />
                    <span className="min-w-0 text-sm">
                      <span className="font-semibold text-vetvax-text-main">{it.name}</span>
                      {it.pet_name ? <span className="text-vetvax-text-secondary"> • {it.pet_name}</span> : null}
                      {pending.length > 0 ? (
                        <span className="block text-xs text-amber-700">
                          Já tem retorno em {pending.map((p) => formatDateBr(p.due_date)).join(", ")}
                        </span>
                      ) : null}
                    </span>
                  </label>
                  <Input
                    type="number"
                    min={1}
                    aria-label={`Quantidade de ${it.name}`}
                    className="h-9 w-20 shrink-0"
                    value={choices[i]?.quantity ?? 1}
                    onChange={(e) => setChoice(i, { quantity: Math.max(1, Number(e.target.value) || 1) })}
                  />
                </div>
              );
            })}
          </div>

          <div className="grid gap-2">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label className="vetvax-label">Data do retorno</Label>
                <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </div>
              <div className="grid gap-2">
                <Label className="vetvax-label">Horário (opcional)</Label>
                <Input type="time" step={300} value={dueTime} onChange={(e) => setDueTime(e.target.value)} />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {SHORTCUTS.map((s) => (
                <Button
                  key={s.label}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (!row) return;
                    setDueDate(dayjs(row.applied_date).add(s.amount, s.unit).format("YYYY-MM-DD"));
                    setNotes(s.note);
                  }}
                >
                  {s.label}
                </Button>
              ))}
            </div>
            <p className="text-xs text-vetvax-text-tertiary">Os atalhos contam a partir da data da aplicação.</p>
          </div>

          <div className="grid gap-2">
            <Label className="vetvax-label">Observação</Label>
            <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ex: dose anual, reforço..." />
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={save.isPending}>
              Cancelar
            </Button>
            <Button onClick={() => save.mutate()} disabled={save.isPending || selected === 0 || !dueDate}>
              {save.isPending ? "Agendando..." : `Agendar ${selected} ${selected === 1 ? "retorno" : "retornos"}`}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
