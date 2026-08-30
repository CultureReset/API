import type { NextFunction, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { ApiError } from '../lib/errors';
import { env } from '../config/env';

export function notFoundHandler(req: Request, _res: Response, next: NextFunction) {
  next(ApiError.notFound(`No route for ${req.method} ${req.originalUrl}`));
}

export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  let status = 500;
  let code = 'internal_error';
  let message = 'Something went wrong on our end';
  let details: unknown;

  if (error instanceof ApiError) {
    status = error.status;
    code = error.code;
    message = error.message;
    details = error.details;
  } else if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') {
      status = 409;
      code = 'conflict';
      const target = (error.meta?.target as string[] | undefined)?.join(', ');
      message = target ? `That ${target} is already in use` : 'That record already exists';
    } else if (error.code === 'P2025') {
      status = 404;
      code = 'not_found';
      message = 'Resource not found';
    } else if (error.code === 'P2003') {
      status = 409;
      code = 'conflict';
      message = 'That record is still referenced by other data';
    } else {
      status = 400;
      code = 'database_error';
      message = 'The request could not be completed';
    }
  } else if (error instanceof Prisma.PrismaClientValidationError) {
    status = 400;
    code = 'bad_request';
    message = 'The request payload was not valid';
  }

  if (status >= 500) {
    // eslint-disable-next-line no-console
    console.error('[error]', error);
  }

  res.status(status).json({
    error: {
      code,
      message,
      ...(details ? { details } : {}),
      ...(env.isProduction || status < 500
        ? {}
        : { stack: error instanceof Error ? error.stack : undefined }),
    },
  });
}
