import { useEffect, useMemo, useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Calendar as CalendarIcon, Plus, Trash2 } from "lucide-react";
import { useFieldArray, useForm, type FieldErrors } from "react-hook-form";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { z } from "zod";
import { supabase } from "@/lib/supabase";
import type { CatalogItem, Pet } from "@/types/vetvax";
import { dayjs } from "@/lib/datetime";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/hooks/use-toast";
import TutorCombobox from "@/components/tutors/TutorCombobox";
import TutorUpsertDialog from "@/components/tutors/TutorUpsertDialog";
import PetUpsertDialog from "@/components/tutors/PetUpsertDialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { cn } from "@/lib/utils";
import { flashField, useShake } from "@/lib/formFeedback";
import { normalizeSearchText } from "@/lib/search";
import PageHeader from "@/components/layout/PageHeader";
import FormSection from "@/components/vetvax/FormSection";
import SummaryCard from "@/components/vetvax/SummaryCard";
import ActionButton from "@/components/vetvax/ActionButton";
import { CounterBookingNotice, useCounterTutors } from "@/components/vetvax/CounterBookingNotice";
import { parseCounterBooking, pickDueReminder } from "@/lib/counterBooking";
import FutureRemindersField, { type FutureReminderRow } from "@/components/vetvax/FutureRemindersField";

const itemSchema = z.object({
  catalog_item_id: z.string().uuid("Selecione um item"),
  quantity: z.coerce.number().int().min(1, "Qtd. > 0"),
  pet_id: z.string().optional().nullable(),
  free_description: z.string().optional().nullable(),
  reminder_id: z.string().optional().nullable(),
});

const schema = z.object({
  tutor_id: z.string().uuid("Selecione um tutor"),
  applied_date: z.string().min(10, "Informe a data"),
  notes: z.string().optional().nullable(),
  separate_by_pet: z.boolean().default(false),
  items: z.array(itemSchema).min(1, "Adicione ao menos 1 item"),
});

type Values = z.infer<typeof schema>;

function useQueryParam(name: string) {
  const { search } = useLocation();
  return useMemo(() => new URLSearchParams(search).get(name), [search, name]);
}

const BLANK_ITEM = { catalog_item_id: "", quantity: 1, pet_id: null, free_description: null };

/** Item do catálogo pelo nome escrito no lembrete ou no balcão. */
function findCatalogItem(list: CatalogItem[], name: string | null) {
  const target = normalizeSearchText(name);
  if (!target) return undefined;
  const exact = list.find((c) => normalizeSearchText(c.name) === target);
  if (exact) return exact;

  // Old imported reminders use another spelling ("V8 - IMPORTADA" vs "Vacina V8 (IMPORTADA)"):
  // compare word by word and take the catalog item that has all the words with the fewest extras.
  const words = (s: string | null) => normalizeSearchText(s).split(/[^a-z0-9]+/).filter(Boolean);
  const targetWords = words(name);
  let best: (typeof list)[number] | undefined;
  let bestExtra = Infinity;
  for (const c of list) {
    const cWords = words(c.name);
    if (!targetWords.every((w) => cWords.includes(w))) continue;
    const extra = cWords.length - targetWords.length;
    if (extra < bestExtra) {
      best = c;
      bestExtra = extra;
    }
  }
  return best ?? list.find((c) => normalizeSearchText(c.name).includes(target) || target.includes(normalizeSearchText(c.name)));
}

export default function VaccinationNew() {
  const nav = useNavigate();
  // Screen that opened this form (e.g. the filtered reminders list): saving or cancelling returns there.
  const returnTo = (useLocation().state as { returnTo?: unknown } | null)?.returnTo;
  const backTo = typeof returnTo === "string" && returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/dashboard";
  const tutorParam = useQueryParam("tutor");
  const resolveReminderParam = useQueryParam("resolveReminder");
  // Aberto pelo VetFlow ("Atendido · VetVAX"): telefone, nome e vacina do agendamento do balcão.
  const { hash } = useLocation();
  const counter = useMemo(() => parseCounterBooking(hash), [hash]);
  const counterSearch = useCounterTutors(counter);
  const [counterTutor, setCounterTutor] = useState<string | null>(null);
  const dueReminder = useQuery({
    queryKey: ["vaccination", "dueReminder", counterTutor],
    enabled: !!counterTutor,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("reminders")
        .select("id, due_date")
        .eq("tutor_id", counterTutor!)
        .eq("status", "ATIVO")
        .eq("is_active", true);
      if (error) throw error;
      return pickDueReminder((data ?? []) as { id: string; due_date: string }[], dayjs().format("YYYY-MM-DD"));
    },
  });
  const reminderId = resolveReminderParam ?? dueReminder.data?.id ?? null;

  const [openNewTutor, setOpenNewTutor] = useState(false);
  const { shakeClass, trigger: shakeSubmit } = useShake();
  const [newPetForItem, setNewPetForItem] = useState<number | null>(null);

  const catalog = useQuery({
    queryKey: ["catalog", "active"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("catalog_items")
        .select("id, org_id, name, category, requires_description, allows_origin, default_origin, is_active")
        .eq("is_active", true)
        .order("category", { ascending: true })
        .order("name", { ascending: true });
      if (error) throw error;
      return (data ?? []) as CatalogItem[];
    },
  });

  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      tutor_id: tutorParam ?? "",
      applied_date: dayjs().format("YYYY-MM-DD"),
      notes: "",
      separate_by_pet: false,
      items: [BLANK_ITEM],
    },
  });

  const [nextReminders, setNextReminders] = useState<FutureReminderRow[]>([]);

  useEffect(() => {
    if (tutorParam) form.setValue("tutor_id", tutorParam);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tutorParam]);

  const tutorId = form.watch("tutor_id");

  const pets = useQuery({
    queryKey: ["pets", "byTutor", tutorId],
    enabled: !!tutorId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("pets")
        .select("id, org_id, tutor_id, name, species, age_text, birth_date, breed, color, notes, is_active")
        .eq("tutor_id", tutorId)
        .eq("is_active", true)
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Pet[];
    },
  });

  const { fields, append, remove, replace } = useFieldArray({ control: form.control, name: "items" });

  type PrefillReminder = { id: string; tutor_id: string; due_date: string; item_name: string | null; quantity: number | null; pet_id: string | null; pet: { name: string } | null };
  const reminderPrefill = useQuery({
    queryKey: ["vaccination", "prefill", reminderId],
    enabled: !!reminderId,
    queryFn: async () => {
      const cols = "id, tutor_id, due_date, item_name, quantity, pet_id, pet:pets(name)";
      const { data: main, error } = await supabase.from("reminders").select(cols).eq("id", reminderId!).maybeSingle();
      if (error) throw error;
      if (!main) return [] as PrefillReminder[];
      const m = main as unknown as PrefillReminder;
      const { data: sameDay, error: err2 } = await supabase
        .from("reminders")
        .select(cols)
        .eq("tutor_id", m.tutor_id)
        .eq("due_date", m.due_date)
        .eq("status", "ATIVO")
        .eq("is_active", true)
        .order("created_at", { ascending: true });
      if (err2) throw err2;
      const others = ((sameDay ?? []) as unknown as PrefillReminder[]).filter((r) => r.id !== m.id);
      return [m, ...others];
    },
  });

  const prefilledRef = useRef(false);
  const [prefillNotes, setPrefillNotes] = useState<{ label: string; matched: boolean }[]>([]);

  useEffect(() => {
    if (prefilledRef.current) return;
    const reminders = reminderPrefill.data;
    if (!reminders || reminders.length === 0 || !catalog.data) return;
    prefilledRef.current = true;

    const items = reminders.map((r) => ({
      catalog_item_id: findCatalogItem(catalog.data, r.item_name)?.id ?? "",
      quantity: r.quantity ?? 1,
      pet_id: r.pet_id,
      free_description: null,
      reminder_id: r.id,
    }));

    form.setValue("tutor_id", reminders[0].tutor_id, { shouldValidate: true });
    form.setValue("separate_by_pet", reminders.some((r) => r.pet_id));
    replace(items);
    setPrefillNotes(
      reminders.map((r, i) => ({
        label: [r.pet?.name, r.item_name].filter(Boolean).join(" — ") || "Lembrete",
        matched: !!items[i].catalog_item_id,
      })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reminderPrefill.data, catalog.data]);

  // Balcão, sem lembrete vencendo: já deixa a vacina que foi marcada lá.
  useEffect(() => {
    if (prefilledRef.current || !counter || !catalog.data || dueReminder.data !== null) return;
    prefilledRef.current = true;
    const items = counter.vaccines.flatMap((v) => {
      const item = findCatalogItem(catalog.data, v);
      return item ? [{ ...BLANK_ITEM, catalog_item_id: item.id }] : [];
    });
    if (items.length) replace(items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dueReminder.data, catalog.data]);

  /** Trocar o tutor tira os itens que vieram do lembrete do outro (senão ele seria dado como feito). */
  const pickTutor = (id: string) => {
    if (id !== tutorId && prefillNotes.length > 0) {
      replace([BLANK_ITEM]);
      setPrefillNotes([]);
      form.setValue("separate_by_pet", false);
    }
    form.setValue("tutor_id", id, { shouldValidate: true });
    if (counter && id !== tutorId) {
      prefilledRef.current = false;
      setCounterTutor(id);
    }
  };

  // Um cliente só com esse telefone: já entra escolhido.
  useEffect(() => {
    const found = counterSearch.data;
    if (found?.by === "phone" && found.tutors.length === 1 && !form.getValues("tutor_id")) pickTutor(found.tutors[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counterSearch.data]);

  const save = useMutation({
    mutationFn: async (values: Values) => {
      const catalogMap = new Map((catalog.data ?? []).map((c) => [c.id, c] as const));
      for (const [i, it] of values.items.entries()) {
        const ci = catalogMap.get(it.catalog_item_id);
        if (ci?.requires_description && !it.free_description?.trim()) {
          shakeSubmit();
          flashField(`item-${i}`);
          throw new Error(`O item “${ci.name}” exige descrição.`);
        }
      }

      const { data, error } = await supabase.rpc("register_vaccination", {
        payload: {
          tutor_id: values.tutor_id,
          applied_date: values.applied_date,
          notes: values.notes,
          reference_reminder_id: values.items.find((it) => it.reminder_id)?.reminder_id ?? null,
          items: values.items.map((it) => ({
            catalog_item_id: it.catalog_item_id,
            quantity: it.quantity,
            pet_id: values.separate_by_pet ? it.pet_id : null,
            free_description: it.free_description,
            metadata: {},
          })),
          next_reminders: nextReminders
            .filter((r) => r.catalog_item_id && r.due_date)
            .map((r) => ({
              catalog_item_id: r.catalog_item_id,
              due_date: r.due_date,
              due_time: r.due_time || null,
              pet_id: values.separate_by_pet ? r.pet_id : null,
              notes: r.notes || null,
              quantity: r.quantity || 1,
            })),
        },
      });
      if (error) throw error;
      return data as string;
    },
    onSuccess: async (_id, values) => {
      const resolvedIds = values.items.map((it) => it.reminder_id).filter((id): id is string => !!id);
      const extra = resolvedIds.slice(1);
      if (extra.length > 0) {
        await supabase.from("reminders").update({ status: "FEITO", last_applied_at: values.applied_date }).in("id", extra);
      }
      toast({ title: "Aplicação registrada" });
      nav(backTo);
    },
    onError: (e: unknown) => {
      toast({ title: "Falha ao registrar", description: e instanceof Error ? e.message : "Tente novamente.", variant: "destructive" });
    },
  });

  const onInvalid = (errors: FieldErrors<Values>) => {
    let field = "tutor_id";
    let message = "Selecione o tutor.";
    if (errors.tutor_id) {
      field = "tutor_id";
      message = "Selecione o tutor antes de registrar.";
    } else if (errors.applied_date) {
      field = "applied_date";
      message = "Informe a data da aplicação.";
    } else if (Array.isArray(errors.items)) {
      const idx = errors.items.findIndex((it) => !!it);
      field = `item-${Math.max(idx, 0)}`;
      message = "Selecione o item aplicado.";
    } else if (errors.items) {
      field = "item-0";
      message = "Adicione ao menos 1 item aplicado.";
    }
    shakeSubmit();
    toast({ title: "Falta preencher um campo", description: message, variant: "destructive" });
    flashField(field);
  };

  const separateByPet = form.watch("separate_by_pet");
  const selectedTutor = useQuery({
    queryKey: ["tutor", "summary", tutorId],
    enabled: !!tutorId,
    queryFn: async () => {
      const { data, error } = await supabase.from("tutors").select("name").eq("id", tutorId).maybeSingle();
      if (error) throw error;
      return data?.name ?? null;
    },
  });

  return (
    <div className="space-y-7">
      <PageHeader
        title="Registrar aplicação"
        description="Cadastre a vacina aplicada agora. O sistema cuida do lembrete da próxima dose."
        actions={
          <Button asChild variant="outline">
            <Link to={backTo}>Voltar</Link>
          </Button>
        }
      />

      <form className="vetvax-fade-in grid gap-6 lg:grid-cols-[minmax(0,2fr)_320px]" onSubmit={form.handleSubmit((v) => save.mutate(v), onInvalid)}>
        <div className="space-y-5">
          {counter ? (
            <CounterBookingNotice
              booking={counter}
              search={counterSearch}
              tutorId={tutorId}
              noReminder={dueReminder.data === null}
              onPick={pickTutor}
              onCreate={() => setOpenNewTutor(true)}
            />
          ) : null}
          {prefillNotes.length > 0 ? (
            <div className="rounded-[14px] border border-vetvax-primary-border bg-vetvax-primary-soft px-4 py-3">
              <p className="text-sm font-bold text-vetvax-primary">
                Preenchido a partir {prefillNotes.length === 1 ? "do lembrete" : `de ${prefillNotes.length} lembretes do mesmo dia`} — confira e registre.
              </p>
              <ul className="mt-1 space-y-0.5 text-xs text-vetvax-text-secondary">
                {prefillNotes.map((n, i) => (
                  <li key={i}>
                    • {n.label}
                    {n.matched ? "" : " — vacina não encontrada no catálogo, selecione abaixo"}
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-[11px] text-vetvax-text-tertiary">Para não registrar algum, remova o item na etapa 2 — o lembrete dele continua ativo.</p>
            </div>
          ) : null}
          <FormSection step="1" title="Tutor e data" description="Defina o tutor e a data em que a aplicação aconteceu.">
            <div className="grid gap-4">
              <div className="grid gap-2" data-field="tutor_id">
                <Label className="vetvax-label">Tutor</Label>
                <TutorCombobox
                  value={form.watch("tutor_id")}
                  onChange={pickTutor}
                  onCreateNew={() => setOpenNewTutor(true)}
                />
                {form.formState.errors.tutor_id && <p className="text-sm font-semibold text-destructive">⚠ {form.formState.errors.tutor_id.message}</p>}
              </div>

              <div className="grid gap-2 sm:w-[240px]" data-field="applied_date">
                <Label className="vetvax-label">Data da aplicação</Label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      className={cn("w-full justify-start text-left font-medium", !form.watch("applied_date") && "text-vetvax-text-tertiary")}
                    >
                      <CalendarIcon className="mr-2 h-4 w-4" />
                      {form.watch("applied_date") ? dayjs(form.watch("applied_date")).format("DD/MM/YYYY") : "Selecionar data"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto rounded-control p-3" align="start">
                    <Calendar
                      mode="single"
                      selected={form.watch("applied_date") ? new Date(form.watch("applied_date") + "T00:00:00") : undefined}
                      onSelect={(d) => {
                        if (!d) return;
                        form.setValue("applied_date", dayjs(d).format("YYYY-MM-DD"), { shouldValidate: true });
                      }}
                      initialFocus
                      className="rounded-control"
                    />
                  </PopoverContent>
                </Popover>
                {form.formState.errors.applied_date && <p className="text-xs text-destructive">{form.formState.errors.applied_date.message}</p>}
              </div>

              <div className="flex items-center justify-between rounded-[14px] border border-vetvax-border-soft bg-gradient-to-r from-vetvax-surface-panel to-vetvax-surface-alt px-4 py-3.5">
                <div>
                  <p className="text-sm font-semibold text-vetvax-text-main">Vincular itens aos pets</p>
                  <p className="vetvax-help-text">Ative quando precisar indicar exatamente qual pet recebeu cada item.</p>
                </div>
                <Switch checked={separateByPet} onCheckedChange={(v) => form.setValue("separate_by_pet", v)} />
              </div>
            </div>
          </FormSection>

          <FormSection
            step="2"
            title="Itens aplicados"
            description="Adicione as vacinas, medicações e itens aplicados."
            actions={
              <ActionButton
                type="button"
                emphasis="secondary"
                onClick={() => append(BLANK_ITEM)}
              >
                <Plus className="h-4 w-4" />
                Adicionar item
              </ActionButton>
            }
          >
            <div className="space-y-3">
              {fields.map((f, idx) => {
                const catId = form.watch(`items.${idx}.catalog_item_id`);
                const cat = (catalog.data ?? []).find((c) => c.id === catId);
                const needsDesc = !!cat?.requires_description;

                return (
                  <div key={f.id} data-field={`item-${idx}`} className="rounded-[14px] border border-vetvax-border-soft bg-vetvax-surface-panel/80 p-4 shadow-sm">
                    <div className="grid gap-3 sm:grid-cols-12 sm:items-end">
                      <div className="grid gap-2 sm:col-span-5">
                        <Label className="vetvax-label">Item</Label>
                        <Select value={catId || ""} onValueChange={(v) => form.setValue(`items.${idx}.catalog_item_id`, v, { shouldValidate: true })}>
                          <SelectTrigger>
                            <SelectValue placeholder="Selecione..." />
                          </SelectTrigger>
                          <SelectContent className="rounded-control">
                            {(catalog.data ?? []).map((c) => (
                              <SelectItem key={c.id} value={c.id}>
                                {c.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {form.formState.errors.items?.[idx]?.catalog_item_id && (
                          <p className="text-sm font-semibold text-destructive">⚠ Selecione o item aplicado</p>
                        )}
                      </div>

                      <div className="grid gap-2 sm:col-span-2">
                        <Label className="vetvax-label">Qtd.</Label>
                        <Input type="number" min={1} {...form.register(`items.${idx}.quantity` as const)} />
                      </div>

                      <div className="grid gap-2 sm:col-span-4">
                        <Label className="vetvax-label">Pet (opcional)</Label>
                        <Select
                          value={(form.watch(`items.${idx}.pet_id`) ?? "") || ""}
                          onValueChange={(v) => {
                            if (!v) return;
                            if (v === "_new") {
                              setNewPetForItem(idx);
                              return;
                            }
                            form.setValue(`items.${idx}.pet_id`, v === "_none" ? null : v, { shouldValidate: true });
                          }}
                          disabled={!separateByPet || !tutorId}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder={separateByPet ? "Selecione..." : "Desligado"} />
                          </SelectTrigger>
                          <SelectContent className="rounded-control">
                            <SelectItem value="_none">Sem pet</SelectItem>
                            {(pets.data ?? []).map((p) => (
                              <SelectItem key={p.id} value={p.id}>
                                {p.name}
                              </SelectItem>
                            ))}
                            <SelectItem value="_new" className="font-semibold text-vetvax-primary">
                              + Cadastrar novo pet
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="sm:col-span-1 flex justify-end">
                        <Button type="button" variant="ghost" size="icon" onClick={() => remove(idx)} disabled={fields.length === 1}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>

                    {needsDesc ? (
                      <div className="mt-3 grid gap-2">
                        <Label className="vetvax-label">Descrição (obrigatória)</Label>
                        <Textarea rows={2} placeholder="Ex: dose e observações do item..." {...form.register(`items.${idx}.free_description` as const)} />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </FormSection>

          <FormSection
            step="3"
            title="Próximos retornos"
            description="Opcional: agende quantos lembretes precisar, cada um com sua própria vacina e data — por exemplo, reforço em 15 dias e revacinação anual."
          >
            <FutureRemindersField
              rows={nextReminders}
              onChange={setNextReminders}
              baseDate={form.watch("applied_date")}
              catalog={catalog.data ?? []}
              pets={pets.data ?? []}
              showPetSelect={separateByPet}
              firstRowDefaults={{
                catalog_item_id: form.watch("items.0.catalog_item_id") || "",
                quantity: form.watch("items.0.quantity") || 1,
                pet_id: separateByPet ? (form.watch("items.0.pet_id") ?? null) : null,
              }}
            />
          </FormSection>

          <FormSection step="4" title="Observações">
            <Textarea rows={5} className="min-h-[120px]" placeholder="Informações importantes para a equipe..." {...form.register("notes")} />
          </FormSection>
        </div>

        <SummaryCard
          sticky
          title="Resumo"
          footer={
            <>
              <ActionButton type="submit" emphasis="primary" className={cn("h-11 w-full", shakeClass)} disabled={save.isPending}>
                {save.isPending ? "Registrando..." : "Registrar aplicação"}
              </ActionButton>
              <ActionButton asChild type="button" emphasis="secondary" className="w-full">
                <Link to={backTo}>Voltar</Link>
              </ActionButton>
            </>
          }
        >
          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between border-b border-vetvax-border-soft pb-2">
              <span className="text-vetvax-text-tertiary">Tutor</span>
              <span className="max-w-[180px] truncate font-semibold text-vetvax-text-main">{selectedTutor.data ?? "Não selecionado"}</span>
            </div>
            <div className="flex items-center justify-between border-b border-vetvax-border-soft pb-2">
              <span className="text-vetvax-text-tertiary">Data</span>
              <span className="font-semibold text-vetvax-text-main">
                {form.watch("applied_date") ? dayjs(form.watch("applied_date")).format("DD/MM/YYYY") : "--"}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-vetvax-text-tertiary">Itens</span>
              <span className="font-semibold text-vetvax-text-main">{fields.length}</span>
            </div>
          </div>
        </SummaryCard>
      </form>

      {tutorId ? (
        <PetUpsertDialog
          open={newPetForItem !== null}
          onOpenChange={(v) => {
            if (!v) setNewPetForItem(null);
          }}
          tutorId={tutorId}
          initial={null}
          onSaved={async (petId) => {
            await pets.refetch();
            if (petId && newPetForItem !== null) {
              form.setValue(`items.${newPetForItem}.pet_id`, petId, { shouldValidate: true });
            }
            setNewPetForItem(null);
          }}
        />
      ) : null}

      <TutorUpsertDialog
        open={openNewTutor}
        onOpenChange={setOpenNewTutor}
        initial={null}
        defaults={counter}
        onSaved={(id) => {
          setOpenNewTutor(false);
          pickTutor(id);
        }}
      />
    </div>
  );
}
