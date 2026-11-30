import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { planCreateSchema, planShapeIssues, productCreateSchema } from '@gatefit/shared';
import { PrismaPg } from '@prisma/adapter-pg';
import { z } from 'zod';
import { PrismaClient } from '../src/generated/prisma/client';

// Loads a new club's plans and shop products from a JSON file, for onboarding (docs/RUNBOOK.md
// "Club catalog"). Each entry is checked with the same schemas the panel uses and written as
// PlansService.create / ProductsService.create would, with an audit record by the system
// (actor_id null, source "catalog"). Safe to run again: an existing plan or product of the
// same name is left as it is.
//   pnpm --filter api load:catalog <organization-slug> <file.json> [--dry-run]

const catalogSchema = z.object({
  plans: z.array(planCreateSchema).max(200).default([]),
  products: z.array(productCreateSchema).max(500).default([]),
});

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set (see .env.example)`);
  }
  return value;
}

/** As PlansService: a single visit is one visit, a duration plan has no limit. */
function visitLimitFor(type: string, visitLimit: number | null | undefined): number | null {
  if (type === 'single') return 1;
  return type === 'duration' ? null : (visitLimit ?? null);
}

async function load(prisma: PrismaClient, slug: string, file: string, dryRun: boolean) {
  const catalog = catalogSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  for (const plan of catalog.plans) {
    const issues = planShapeIssues(plan);
    if (issues.length > 0) {
      throw new Error(`Plan "${plan.name}": ${issues.map((issue) => issue.message).join('; ')}`);
    }
  }
  const organization = await prisma.organization.findUnique({ where: { slug } });
  if (!organization) {
    throw new Error(`No organization "${slug}"`);
  }
  const locations = await prisma.location.findMany({
    where: { organizationId: organization.id, deletedAt: null },
    select: { id: true },
  });
  const known = new Set(locations.map((location) => location.id));
  for (const plan of catalog.plans) {
    const unknown = plan.restrictions.locationIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new Error(`Plan "${plan.name}": unknown locations ${unknown.join(', ')}`);
    }
  }

  const summary = await prisma.$transaction(async (tx) => {
    const added = { plans: [] as string[], products: [] as string[], skipped: [] as string[] };
    for (const plan of catalog.plans) {
      const existing = await tx.plan.findFirst({
        where: { organizationId: organization.id, name: plan.name, deletedAt: null },
        select: { id: true },
      });
      if (existing) {
        added.skipped.push(`plan "${plan.name}"`);
        continue;
      }
      const row = await tx.plan.create({
        data: {
          organizationId: organization.id,
          name: plan.name,
          description: plan.description ?? null,
          type: plan.type,
          term: plan.term,
          durationValue: plan.durationValue,
          durationUnit: plan.durationUnit,
          visitLimit: visitLimitFor(plan.type, plan.visitLimit),
          priceMinor: BigInt(plan.priceMinor),
          currency: organization.currency,
          restrictions: plan.restrictions,
          trainingDays: plan.trainingDays,
          freezeMaxDays: plan.freeze.maxDays,
          freezeMaxTimes: plan.freeze.maxTimes,
          freezeMinDays: plan.freeze.minDays,
          freezeFeeMinor: BigInt(plan.freeze.feeMinor),
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: organization.id,
          actorId: null,
          action: 'plan.create',
          entity: 'plan',
          entityId: row.id,
          after: {
            name: plan.name,
            type: plan.type,
            priceMinor: plan.priceMinor,
            currency: organization.currency,
            source: 'catalog',
          },
        },
      });
      added.plans.push(plan.name);
    }
    for (const product of catalog.products) {
      const existing = await tx.product.findFirst({
        where: { organizationId: organization.id, name: product.name },
        select: { id: true },
      });
      if (existing) {
        added.skipped.push(`product "${product.name}"`);
        continue;
      }
      const row = await tx.product.create({
        data: {
          organizationId: organization.id,
          name: product.name,
          category: product.category || null,
          barcode: product.barcode || null,
          baseUnit: product.baseUnit,
          lowStockThreshold: product.lowStockThreshold ?? null,
          ikpuCode: product.ikpuCode || null,
          vatRateBp: product.vatRateBp ?? null,
          currency: organization.currency,
          units: {
            create: product.units.map((unit) => ({
              name: unit.name,
              baseQuantity: unit.baseQuantity,
              priceMinor: unit.priceMinor === null ? null : BigInt(unit.priceMinor),
              isActive: unit.isActive ?? true,
            })),
          },
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId: organization.id,
          actorId: null,
          action: 'product.create',
          entity: 'product',
          entityId: row.id,
          after: {
            name: product.name,
            baseUnit: product.baseUnit,
            units: product.units.map((unit) => ({
              name: unit.name,
              baseQuantity: unit.baseQuantity,
              priceMinor: unit.priceMinor,
            })),
            source: 'catalog',
          },
        },
      });
      added.products.push(product.name);
    }
    if (dryRun) {
      // Everything was checked against the database; nothing is kept.
      throw new DryRun(added);
    }
    return added;
  });
  return summary;
}

class DryRun extends Error {
  constructor(readonly summary: { plans: string[]; products: string[]; skipped: string[] }) {
    super('dry run');
  }
}

async function main(): Promise<void> {
  const [slug, file, flag] = process.argv.slice(2);
  if (!slug || !file) {
    throw new Error(
      'Usage: pnpm --filter api load:catalog <organization-slug> <file.json> [--dry-run]',
    );
  }
  const rootEnv = resolve(process.cwd(), '../../.env');
  if (existsSync(rootEnv)) {
    process.loadEnvFile(rootEnv);
  }
  // Like the seed: it writes across the organization, so it runs as the schema owner.
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: requireEnv('DATABASE_ADMIN_URL') }),
  });
  const dryRun = flag === '--dry-run';
  try {
    const summary = await load(prisma, slug, resolve(file), dryRun);
    console.log(JSON.stringify({ organization: slug, ...summary }, null, 2));
  } catch (error) {
    if (error instanceof DryRun) {
      console.log(JSON.stringify({ organization: slug, dryRun: true, ...error.summary }, null, 2));
      return;
    }
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
