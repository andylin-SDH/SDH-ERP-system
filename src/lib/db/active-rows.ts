/**
 * 軟刪列的唯一出入口是軟刪、還原、到期清檔。
 * 其餘 select / update 都要先經過 onlyActive，避免改到或讀到已封存的列。
 */
export function onlyActive<Q extends { is: (column: string, value: null) => Q }>(query: Q): Q {
  return query.is("deleted_at", null);
}
