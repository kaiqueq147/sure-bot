/**
 * Índice par (ou grupo) -> ids das oportunidades dele. A avaliação incremental dos motores fecha
 * só as oportunidades dos pares que passaram pela conta: percorrer todas a cada odd nova (milhares
 * com o "sure perdendo" ligado, dezenas de vezes por segundo no ritmo da Polymarket) era 13% do
 * event loop e a maior fonte de alocação do app.
 */
export type OppIndex = Map<string, Set<string>>;

export function indexOpp(index: OppIndex, pairId: string, id: string): void {
  let ids = index.get(pairId);
  if (!ids) index.set(pairId, (ids = new Set()));
  ids.add(id);
}

export function unindexOpp(index: OppIndex, pairId: string, id: string): void {
  const ids = index.get(pairId);
  if (!ids) return;
  ids.delete(id);
  if (!ids.size) index.delete(pairId);
}
