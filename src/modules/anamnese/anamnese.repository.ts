import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/core/db";
import {
  anamneseForms,
  type AnamneseProcedure,
  type AnamneseRow,
  type NewAnamneseRow,
} from "./anamnese.schema";

/** Único ponto do módulo com acesso ao banco. Nenhuma regra aqui. */

export async function findById(id: string): Promise<AnamneseRow | undefined> {
  const [row] = await db.select().from(anamneseForms).where(eq(anamneseForms.id, id)).limit(1);
  return row;
}

/** Busca a ficha pelo hash do token do link público. */
export async function findByTokenHash(hash: string): Promise<AnamneseRow | undefined> {
  const [row] = await db
    .select()
    .from(anamneseForms)
    .where(eq(anamneseForms.publicTokenHash, hash))
    .limit(1);
  return row;
}

/** Todas as fichas de uma cliente, da mais recente para a mais antiga. */
export async function listByClient(clientId: string): Promise<AnamneseRow[]> {
  return db
    .select()
    .from(anamneseForms)
    .where(eq(anamneseForms.clientId, clientId))
    .orderBy(desc(anamneseForms.createdAt));
}

/** A ficha vigente da cliente é a mais recente (rascunho ou assinada). */
export async function findCurrentByClient(clientId: string): Promise<AnamneseRow | undefined> {
  const [row] = await db
    .select()
    .from(anamneseForms)
    .where(eq(anamneseForms.clientId, clientId))
    .orderBy(desc(anamneseForms.createdAt))
    .limit(1);
  return row;
}

/**
 * Rascunho aberto da cliente para um procedimento — evita abrir dois rascunhos
 * soltos do mesmo tipo. É por procedimento: dá para ter, ao mesmo tempo, um
 * rascunho de lash lifting e outro de henna para a mesma cliente.
 */
export async function findOpenDraftByClient(
  clientId: string,
  procedure: AnamneseProcedure,
): Promise<AnamneseRow | undefined> {
  const [row] = await db
    .select()
    .from(anamneseForms)
    .where(
      and(
        eq(anamneseForms.clientId, clientId),
        eq(anamneseForms.procedure, procedure),
        eq(anamneseForms.status, "DRAFT"),
      ),
    )
    .orderBy(desc(anamneseForms.createdAt))
    .limit(1);
  return row;
}

export async function insert(values: NewAnamneseRow): Promise<AnamneseRow> {
  const [row] = await db.insert(anamneseForms).values(values).returning();
  if (!row) throw new Error("Falha ao criar a anamnese.");
  return row;
}

/**
 * Atualiza só se ainda for rascunho — a cláusula protege contra corrida com a
 * assinatura. Devolve undefined se a ficha já não era mais um rascunho.
 *
 * `submittedAt` é o envio da cliente que quem chamou tinha lido (`null` = ainda
 * não enviou). Se ele mudou nesse meio-tempo, nada é gravado: é o que impede uma
 * tela aberta há tempo de escrever por cima do que a cliente acabou de assinar.
 */
export async function updateDraft(
  id: string,
  values: Partial<NewAnamneseRow>,
  expected?: { submittedAt: Date | null },
): Promise<AnamneseRow | undefined> {
  const filters = [eq(anamneseForms.id, id), eq(anamneseForms.status, "DRAFT")];
  if (expected) {
    filters.push(
      expected.submittedAt
        ? eq(anamneseForms.clientSubmittedAt, expected.submittedAt)
        : isNull(anamneseForms.clientSubmittedAt),
    );
  }

  const [row] = await db
    .update(anamneseForms)
    .set(values)
    .where(and(...filters))
    .returning();
  return row;
}

export async function deleteDraft(id: string): Promise<boolean> {
  const [row] = await db
    .delete(anamneseForms)
    .where(and(eq(anamneseForms.id, id), eq(anamneseForms.status, "DRAFT")))
    .returning({ id: anamneseForms.id });
  return Boolean(row);
}

export async function countByClient(clientId: string): Promise<number> {
  const rows = await db
    .select({ id: anamneseForms.id })
    .from(anamneseForms)
    .where(eq(anamneseForms.clientId, clientId));
  return rows.length;
}
