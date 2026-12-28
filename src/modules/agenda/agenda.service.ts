import type { z } from "zod";
import { BadRequestError, ConflictError, NotFoundError } from "@/core/api/errors";
import type { SessionUser } from "@/core/auth/session";
import { addMinutes, formatTime } from "@/core/utils/date";
import { formatPhone } from "@/core/utils/phone";
import type {
  AgendaRange,
  AppointmentDto,
  AppointmentServiceItemDto,
  ProfessionalDto,
  ServiceDto,
  createAppointmentSchema,
  createProfessionalSchema,
  createServiceSchema,
  updateAppointmentSchema,
  updateProfessionalSchema,
  updateServiceSchema,
} from "./agenda.dto";
import { matchSavedServices, sameComposition } from "./agenda.composition";
import * as repository from "./agenda.repository";
import type { AppointmentJoinedRow } from "./agenda.repository";
import type { ProfessionalRow } from "./professional.schema";
import type { ServiceRow } from "./service.schema";

/**
 * Regras da agenda.
 *
 * A mais importante é a de conflito: uma profissional não pode estar em dois
 * atendimentos ao mesmo tempo. A checagem acontece aqui, no serviço, e não num
 * índice único do banco — porque a colisão é de INTERVALO, não de valor, e
 * porque a mensagem de erro precisa dizer com quem o horário bate para a
 * recepção resolver na hora.
 */

// ── Apresentação ──────────────────────────────────────────────────────────────

function toServiceDto(row: ServiceRow): ServiceDto {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    durationMin: row.durationMin,
    priceCents: row.priceCents,
    color: row.color,
    description: row.description,
    active: row.active,
  };
}

function toProfessionalDto(row: ProfessionalRow): ProfessionalDto {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    phone: row.phone,
    active: row.active,
    sortOrder: row.sortOrder,
  };
}

function toAppointmentDto(row: AppointmentJoinedRow): AppointmentDto {
  const primaryService = row.services[0] ?? {
    id: "",
    name: "Procedimento",
    durationMin: 0,
    priceCents: 0,
    color: "#be3f6c",
    category: "CILIOS" as const,
  };

  return {
    id: row.id,
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    status: row.status,
    priceCents: row.priceCents,
    notes: row.notes,
    reminderSentAt: row.reminderSentAt?.toISOString() ?? null,
    cancelReason: row.cancelReason,
    client: {
      id: row.clientId,
      name: row.clientName,
      phone: row.clientPhone,
      phoneFormatted: formatPhone(row.clientPhone),
    },
    services: row.services,
    service: primaryService,
    professional: {
      id: row.professionalId,
      name: row.professionalName,
      color: row.professionalColor,
    },
  };
}

// ── Procedimentos ─────────────────────────────────────────────────────────────

export async function listServices(includeInactive = false): Promise<ServiceDto[]> {
  const rows = await repository.listServices(includeInactive);
  return rows.map(toServiceDto);
}

export async function createService(
  input: z.output<typeof createServiceSchema>,
): Promise<ServiceDto> {
  const row = await repository.insertService(input);
  return toServiceDto(row);
}

export async function updateService(
  id: string,
  input: z.output<typeof updateServiceSchema>,
): Promise<ServiceDto> {
  // Desativar um procedimento com agendamento futuro deixaria a agenda
  // apontando para algo que "não existe mais" — melhor avisar antes.
  if (input.active === false && (await repository.hasFutureAppointmentsForService(id))) {
    throw new ConflictError(
      "Este procedimento tem agendamentos futuros. Remarque-os antes de desativá-lo.",
    );
  }

  const row = await repository.updateServiceRow(id, input);
  if (!row) throw new NotFoundError("Procedimento");
  return toServiceDto(row);
}

// ── Profissionais ─────────────────────────────────────────────────────────────

export async function listProfessionals(includeInactive = false): Promise<ProfessionalDto[]> {
  const rows = await repository.listProfessionals(includeInactive);
  return rows.map(toProfessionalDto);
}

/** Profissionais ativas com o login a que pertencem, para a anamnese saber em
 *  nome de quem a ficha é assinada. Fora do DTO: a agenda não precisa do vínculo. */
export async function listSigningProfessionals(): Promise<
  Array<{ id: string; name: string; userId: string | null }>
> {
  const rows = await repository.listProfessionals(false);
  return rows.map((row) => ({ id: row.id, name: row.name, userId: row.userId }));
}

export async function createProfessional(
  input: z.output<typeof createProfessionalSchema>,
): Promise<ProfessionalDto> {
  const row = await repository.insertProfessional(input);
  return toProfessionalDto(row);
}

export async function updateProfessional(
  id: string,
  input: z.output<typeof updateProfessionalSchema>,
): Promise<ProfessionalDto> {
  const row = await repository.updateProfessionalRow(id, input);
  if (!row) throw new NotFoundError("Profissional");
  return toProfessionalDto(row);
}

// ── Agendamentos ──────────────────────────────────────────────────────────────

export async function listAgenda(range: AgendaRange): Promise<AppointmentDto[]> {
  if (range.to <= range.from) {
    throw new BadRequestError("O fim do período precisa ser depois do início.");
  }
  // Trava de sanidade: uma janela absurda derrubaria a resposta.
  const MAX_DAYS = 120;
  const days = (range.to.getTime() - range.from.getTime()) / 86_400_000;
  if (days > MAX_DAYS) {
    throw new BadRequestError(`Consulte no máximo ${MAX_DAYS} dias por vez.`);
  }

  const rows = await repository.listAppointmentsInRange({
    from: range.from,
    to: range.to,
    professionalId: range.professionalId,
    includeCanceled: range.includeCanceled,
  });
  return rows.map(toAppointmentDto);
}

export async function getAppointment(id: string): Promise<AppointmentDto> {
  const row = await repository.findAppointmentById(id);
  if (!row) throw new NotFoundError("Agendamento");
  return toAppointmentDto(row);
}

export async function listClientHistory(clientId: string): Promise<AppointmentDto[]> {
  const rows = await repository.listAppointmentsByClient(clientId);
  return rows.map(toAppointmentDto);
}

/** Última visita de cada cliente (para o marketing decidir quem sumiu). */
export async function getLastVisitByClient(): Promise<Map<string, Date>> {
  return repository.lastVisitByClient();
}

/**
 * Recusa o horário se a profissional já estiver ocupada, dizendo com quem e
 * quando — sem isso a recepção teria de sair procurando o conflito na grade.
 */
async function assertNoConflict(params: {
  professionalId: string;
  startAt: Date;
  endAt: Date;
  excludeId?: string;
}): Promise<void> {
  const clashes = await repository.findOverlappingAppointments(params);
  const clash = clashes[0];
  if (!clash) return;

  throw new ConflictError(
    `${clash.professionalName} já tem ${clash.clientName} das ${formatTime(clash.startAt)} às ${formatTime(clash.endAt)}.`,
    { startAt: ["Horário ocupado para esta profissional."] },
  );
}

export async function createAppointment(
  input: z.output<typeof createAppointmentSchema>,
  user: SessionUser,
): Promise<AppointmentDto> {
  const serviceIds = input.serviceIds;
  if (!serviceIds || serviceIds.length === 0) {
    throw new BadRequestError("Escolha ao menos um procedimento.");
  }

  const servicesList: ServiceDto[] = [];
  for (const sId of serviceIds) {
    const s = await repository.findServiceById(sId);
    if (!s) throw new NotFoundError("Procedimento");
    servicesList.push(toServiceDto(s));
  }

  const professional = await repository.findProfessionalById(input.professionalId);
  if (!professional) throw new NotFoundError("Profissional");

  // Duração acumulada = soma das durações de cada procedimento
  const totalDurationMin = servicesList.reduce((sum, s) => sum + s.durationMin, 0);
  const totalPriceCents = servicesList.reduce((sum, s) => sum + s.priceCents, 0);

  // O fim vem da duração acumulada, salvo quando quem agenda informa outro
  const endAt = input.endAt ?? addMinutes(input.startAt, totalDurationMin);
  if (endAt <= input.startAt) {
    throw new BadRequestError("O término precisa ser depois do início.");
  }

  await assertNoConflict({
    professionalId: input.professionalId,
    startAt: input.startAt,
    endAt,
  });

  const row = await repository.insertAppointment(
    {
      clientId: input.clientId,
      serviceId: servicesList[0]?.id ?? null,
      professionalId: input.professionalId,
      startAt: input.startAt,
      endAt,
      status: input.status,
      // Preço congelado no ato: soma de todos os procedimentos ou valor customizado
      priceCents: input.priceCents ?? totalPriceCents,
      notes: input.notes,
      createdBy: user.id,
    },
    servicesList.map((s, index) => ({
      serviceId: s.id,
      durationMin: s.durationMin,
      priceCents: s.priceCents,
      sortOrder: index,
    })),
  );

  return getAppointment(row.id);
}

export async function updateAppointment(
  id: string,
  input: z.output<typeof updateAppointmentSchema>,
): Promise<AppointmentDto> {
  const existing = await repository.findAppointmentById(id);
  if (!existing) throw new NotFoundError("Agendamento");

  const professionalId = input.professionalId ?? existing.professionalId;
  const startAt = input.startAt ?? existing.startAt;

  const requestedServiceIds =
    input.serviceIds && input.serviceIds.length > 0
      ? input.serviceIds
      : input.serviceId
        ? [input.serviceId]
        : undefined;

  // A tela manda os procedimentos em todo salvamento, mesmo quando só se quis
  // concluir o atendimento. Só há composição nova se eles mudaram de fato; e, aí,
  // os que já estavam mantêm a duração e o preço combinados na época.
  let newServicesList: AppointmentServiceItemDto[] | undefined;
  if (
    requestedServiceIds &&
    !sameComposition(
      requestedServiceIds,
      existing.services.map((service) => service.id),
    )
  ) {
    newServicesList = [];
    const saved = matchSavedServices(requestedServiceIds, existing.services);
    for (const [index, serviceId] of requestedServiceIds.entries()) {
      const kept = saved[index];
      if (kept) {
        newServicesList.push(kept);
        continue;
      }
      const service = await repository.findServiceById(serviceId);
      if (!service) throw new NotFoundError("Procedimento");
      newServicesList.push(toServiceDto(service));
    }
  }

  // Trocar o procedimento sem informar novo fim recalcula a duração acumulada
  let endAt = input.endAt ?? existing.endAt;
  if (newServicesList && !input.endAt) {
    const totalDurationMin = newServicesList.reduce((sum, s) => sum + s.durationMin, 0);
    endAt = addMinutes(startAt, totalDurationMin);
  } else if (input.startAt && !input.endAt) {
    // Só mudou o horário: preserva a duração original ao arrastar na grade
    const durationMs = existing.endAt.getTime() - existing.startAt.getTime();
    endAt = new Date(startAt.getTime() + durationMs);
  }

  if (endAt <= startAt) {
    throw new BadRequestError("O término precisa ser depois do início.");
  }

  // Compara valores, não campos enviados: concluir um atendimento que já está na
  // agenda não disputa horário com ninguém.
  const movedOrRescheduled =
    startAt.getTime() !== existing.startAt.getTime() ||
    endAt.getTime() !== existing.endAt.getTime() ||
    professionalId !== existing.professionalId;

  const nextStatus = input.status ?? existing.status;
  const willBlock = nextStatus !== "CANCELED" && nextStatus !== "NO_SHOW";
  const wasBlocking = existing.status !== "CANCELED" && existing.status !== "NO_SHOW";
  const isReactivating = !wasBlocking && willBlock;

  // Um horário cancelado deixa de ocupar a grade. Ao reativá-lo, mesmo sem
  // mover o intervalo, é preciso garantir que ninguém tenha usado a vaga.
  if (willBlock && (movedOrRescheduled || isReactivating)) {
    await assertNoConflict({ professionalId, startAt, endAt, excludeId: id });
  }

  const isCanceling = input.status === "CANCELED" && existing.status !== "CANCELED";
  const recalculatedPriceCents = newServicesList
    ? newServicesList.reduce((sum, service) => sum + service.priceCents, 0)
    : undefined;

  const row = await repository.updateAppointmentRow(
    id,
    {
      ...(input.clientId !== undefined && { clientId: input.clientId }),
      ...(newServicesList && { serviceId: newServicesList[0]?.id ?? null }),
      ...(input.professionalId !== undefined && { professionalId: input.professionalId }),
      ...(input.startAt !== undefined && { startAt }),
      endAt,
      ...(input.priceCents !== undefined
        ? { priceCents: input.priceCents }
        : recalculatedPriceCents !== undefined
          ? { priceCents: recalculatedPriceCents }
          : {}),
      ...(input.status !== null && input.status !== undefined && { status: input.status }),
      ...(input.notes !== undefined && { notes: input.notes }),
      ...(isCanceling && { canceledAt: new Date(), cancelReason: input.cancelReason ?? null }),
      ...(isReactivating && { canceledAt: null, cancelReason: null }),
    },
    newServicesList
      ? newServicesList.map((s, index) => ({
          serviceId: s.id,
          durationMin: s.durationMin,
          priceCents: s.priceCents,
          sortOrder: index,
        }))
      : undefined,
  );

  if (!row) throw new NotFoundError("Agendamento");
  return getAppointment(row.id);
}

export async function deleteAppointment(id: string): Promise<void> {
  const removed = await repository.deleteAppointment(id);
  if (!removed) throw new NotFoundError("Agendamento");
}

/** Marca que o lembrete de WhatsApp foi disparado. */
export async function markReminderSent(id: string): Promise<AppointmentDto> {
  const row = await repository.updateAppointmentRow(id, { reminderSentAt: new Date() });
  if (!row) throw new NotFoundError("Agendamento");
  return getAppointment(row.id);
}
