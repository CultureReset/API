import type { Response } from 'express';

export interface PageMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export function ok<T>(res: Response, data: T, status = 200) {
  return res.status(status).json({ data });
}

export function paginated<T>(res: Response, data: T[], meta: PageMeta) {
  return res.json({ data, meta });
}

export function parsePagination(query: Record<string, unknown>) {
  const page = Math.max(1, Number.parseInt(String(query.page ?? '1'), 10) || 1);
  const perPageRaw = Number.parseInt(String(query.perPage ?? '25'), 10) || 25;
  const perPage = Math.min(200, Math.max(1, perPageRaw));
  return { page, perPage, skip: (page - 1) * perPage, take: perPage };
}

export function pageMeta(page: number, perPage: number, total: number): PageMeta {
  return { page, perPage, total, totalPages: Math.max(1, Math.ceil(total / perPage)) };
}
