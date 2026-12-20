import "reflect-metadata";
import path from "node:path";
import { HttpException, ValidationPipe } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import { itemUploadLimits } from "./item-images.js";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { AppModule } from "./app.module.js";
import { loadConfig } from "./config.js";
import { SessionEvents } from "./session-events.service.js";
import { SessionService } from "./session.service.js";
import { AccessService } from "./security.js";

export async function createApplication() {
  const config = loadConfig();
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter({ logger: false }), { bufferLogs: true });
  const access = app.get(AccessService);
  const events = app.get(SessionEvents);
  // Let the browser separate server time from the POS queue and network delay.
  app.getHttpAdapter().getInstance().addHook("onSend", (request, reply, payload, done) => {
    const route = request.routeOptions.url ?? "";
    if (request.method !== "GET" && (route === "/api/v1/requisitions" || route.startsWith("/api/v1/requisitions/"))) {
      reply.header("Server-Timing", "rom;dur=" + reply.elapsedTime.toFixed(1));
    }
    done(null, payload);
  });
  app.getHttpAdapter().getInstance().addHook("onResponse", (request, reply, done) => {
    if (reply.statusCode >= 200 && reply.statusCode < 300 && ["POST","PUT","PATCH","DELETE"].includes(request.method)) {
      events.notifyChange(request.routeOptions.url ?? "");
    }
    done();
  });
  app.getHttpAdapter().getInstance().addHook("onRequest", (_request, _reply, done) => access.runRequest(done));
  // Fastify plugins share compatible runtime contracts; the casts bridge duplicated Fastify type instances from Nest adapters.
  await app.register(cookie as never);
  await app.register(helmet as never, { contentSecurityPolicy: false });
  // The PWA precaches the web build on first visit. Classify by the matched
  // static route, never by a client-supplied path prefix or file extension.
  const isStatic = (request: FastifyRequest) => request.routeOptions.url === "/*";
  await app.register(rateLimit as never, {
    max: (request: FastifyRequest) => isStatic(request) ? 400 : 100,
    timeWindow: "1 minute",
    keyGenerator: (request: FastifyRequest) => (isStatic(request) ? "assets:" : "api:") + request.ip,
    errorResponseBuilder: () => new HttpException({ code: "RATE_LIMITED", message: "Too many requests. Try again later." }, 429),
  });
  await app.register(multipart as never, { limits: itemUploadLimits });
  await app.register(cors as never, {
    origin: (origin: string | undefined, callback: (error: Error | null, allowedOrigin?: boolean | string) => void) => callback(null, !origin || origin === config.PUBLIC_APP_ORIGIN),
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });
  const publicDirectory = path.resolve(process.cwd(), "dist", "public");
  await app.register(fastifyStatic as never, {
    root: publicDirectory,
    prefix: "/",
  });

  app.setGlobalPrefix("api/v1");
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  await app.get(SessionService).connect();
  return app;
}

export async function bootstrap() {
  const config = loadConfig();
  const app = await createApplication();
  await app.listen(config.API_PORT, "0.0.0.0");
  console.log(JSON.stringify({ event: "api_started", version: config.APP_VERSION, port: config.API_PORT }));
}

if (process.argv[1]?.endsWith("main.ts") || process.argv[1]?.endsWith("main.js")) {
  bootstrap().catch((error) => {
    console.error(JSON.stringify({ event: "api_boot_failure", error: error instanceof Error ? error.message : "unknown" }));
    process.exit(1);
  });
}
