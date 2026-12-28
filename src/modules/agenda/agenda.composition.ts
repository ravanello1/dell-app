/**
 * Composição de um atendimento: quais procedimentos ele tem e por quanto.
 *
 * Duração e preço são congelados na marcação. Editar um atendimento — concluir,
 * anotar algo, mudar o horário — não pode trazer os valores de hoje da tabela
 * para dentro do registro. A tela e o serviço usam estas mesmas funções, para
 * que o que aparece antes de salvar seja o que fica gravado.
 */

/** Os mesmos procedimentos, na mesma ordem. */
export function sameComposition(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * Para cada procedimento pedido, o item que já estava no atendimento, com a
 * duração e o preço combinados na época; `undefined` quando é novo e deve entrar
 * pela tabela atual. O mesmo procedimento duas vezes casa um a um: o segundo só
 * é "antigo" se já havia dois.
 */
export function matchSavedServices<T extends { id: string }>(
  requestedIds: string[],
  saved: T[],
): Array<T | undefined> {
  const remaining = [...saved];
  return requestedIds.map((id) => {
    const index = remaining.findIndex((item) => item.id === id);
    return index === -1 ? undefined : remaining.splice(index, 1)[0];
  });
}
