import { Injectable, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { loadConfig, secureMysqlUrl } from "./config.js";
import { timedQuery } from "./operation-timing.js";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  static create() {
    // The extension runs in the calling async context, unlike global SQL event listeners.
    return new PrismaService().$extends({
      query: {
        $allOperations({ args, query }) {
          return timedQuery(() => query(args));
        },
      },
    });
  }

  constructor() {
    const config = loadConfig();
    super({ datasources: { db: { url: secureMysqlUrl(config.DATABASE_URL) } } });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
