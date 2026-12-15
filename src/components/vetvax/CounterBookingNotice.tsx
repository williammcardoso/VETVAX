import { useQuery } from "@tanstack/react-query";
import { Store, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBrPhoneForDisplay } from "@/lib/phone";
import { supabase } from "@/lib/supabase";
import { nameFilter, sameName, samePhone, type CounterBooking, type CounterTutor } from "@/lib/counterBooking";

const COLS = "id, name, phone1, phone2, neighborhood";
const MAX = 6;

/** Procura o cliente do balcão: primeiro pelo telefone, depois pelo nome. */
export function useCounterTutors(booking: CounterBooking | null) {
  return useQuery({
    queryKey: ["vaccination", "counter", booking?.phone, booking?.name],
    enabled: !!booking,
    queryFn: async (): Promise<{ by: "phone" | "name"; tutors: CounterTutor[] }> => {
      const { phone, name } = booking!;
      const last4 = phone.slice(-4);
      if (last4.length === 4) {
        const { data, error } = await supabase
          .from("tutors")
          .select(COLS)
          .eq("is_active", true)
          .or(`phone1.ilike.%${last4}%,phone2.ilike.%${last4}%`);
        if (error) throw error;
        const found = ((data ?? []) as CounterTutor[]).filter((t) => samePhone(t.phone1, phone) || samePhone(t.phone2, phone));
        if (found.length) return { by: "phone", tutors: found };
      }
      const filter = nameFilter(name);
      if (!filter) return { by: "name", tutors: [] };
      const { data, error } = await supabase.from("tutors").select(COLS).eq("is_active", true).ilike("name", filter).order("name");
      if (error) throw error;
      return { by: "name", tutors: ((data ?? []) as CounterTutor[]).filter((t) => sameName(t.name, name)) };
    },
  });
}

/** Aviso no topo do registro: quem veio do balcão e o que falta escolher. */
export function CounterBookingNotice({
  booking,
  search,
  tutorId,
  noReminder,
  onPick,
  onCreate,
}: {
  booking: CounterBooking;
  search: ReturnType<typeof useCounterTutors>;
  tutorId: string;
  /** Tutor escolhido, mas sem lembrete vencendo. */
  noReminder: boolean;
  onPick: (id: string) => void;
  onCreate: () => void;
}) {
  const tutors = search.data?.tutors ?? [];
  const who = [booking.name, formatBrPhoneForDisplay(booking.phone)].filter(Boolean).join(" · ");

  let message: string;
  if (tutorId) {
    const auto = search.data?.by === "phone" && tutors.length === 1 && tutors[0].id === tutorId;
    message = `${auto ? "Cliente achado pelo telefone — confira o nome." : "Tutor escolhido."}${noReminder ? " Ele não tem lembrete vencendo: confira a vacina abaixo." : ""}`;
  } else if (search.isLoading) message = "Procurando o cliente...";
  else if (search.isError) message = "Não deu para procurar o cliente agora. Escolha o tutor abaixo.";
  else if (!tutors.length) message = "Nenhum cliente com esse telefone ou nome. Escolha o tutor abaixo ou cadastre.";
  else if (search.data?.by === "phone") message = "Mais de um cliente com esse telefone. Qual deles veio?";
  else message = booking.phone ? "Telefone não encontrado. É um destes, pelo nome?" : "É um destes?";

  return (
    <div className="rounded-[14px] border border-vetvax-border-soft bg-vetvax-surface-panel px-4 py-3">
      <p className="flex items-start gap-2 text-sm font-bold text-vetvax-text-main">
        <Store className="mt-0.5 h-4 w-4 shrink-0 text-vetvax-primary" aria-hidden />
        <span className="min-w-0 break-words">Veio do balcão: {who}</span>
      </p>
      {booking.vaccines.length > 0 && <p className="mt-1 text-xs text-vetvax-text-secondary">Vacina marcada: {booking.vaccines.join(" + ")}</p>}
      <p className="mt-1 text-xs text-vetvax-text-secondary" role="status">
        {message}
      </p>
      {!tutorId && !search.isLoading && (
        <div className="mt-2 flex flex-wrap gap-2">
          {tutors.slice(0, MAX).map((t) => (
            <Button key={t.id} type="button" variant="outline" className="h-auto min-h-10 max-w-full flex-col items-start gap-0 whitespace-normal py-1.5 text-left" onClick={() => onPick(t.id)}>
              <span className="break-words text-sm font-semibold">{t.name}</span>
              <span className="text-xs font-normal text-vetvax-text-tertiary">
                {[formatBrPhoneForDisplay(t.phone1 || t.phone2), t.neighborhood].filter(Boolean).join(" · ") || "Sem telefone"}
              </span>
            </Button>
          ))}
          <Button type="button" variant="outline" className="min-h-10" onClick={onCreate}>
            <UserPlus className="mr-1.5 h-4 w-4" aria-hidden /> Cadastrar cliente
          </Button>
        </div>
      )}
      {!tutorId && tutors.length > MAX && (
        <p className="mt-2 text-xs text-vetvax-text-tertiary">Há mais {tutors.length - MAX}: use a busca do campo Tutor, abaixo.</p>
      )}
    </div>
  );
}
