import {
  type AttendanceDayDto,
  type AttendanceDayQuery,
  attendanceDayQuerySchema,
  type AttendanceDto,
  type AttendanceQuery,
  attendanceQuerySchema,
  type CashReportDto,
  type DebtReportDto,
  type DebtReportQuery,
  debtReportQuerySchema,
  type PeriodReportQuery,
  periodReportQuerySchema,
  type PlanReportDto,
  type DailyReportDto,
  type DailyReportQuery,
  dailyReportQuerySchema,
  type MonthlyReportDto,
  type MonthlyReportQuery,
  monthlyReportQuerySchema,
} from '@gatefit/shared';
import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AppRequest } from '../../common/http/app-request';
import { staffCaller } from '../../common/http/staff-request';
import { TenantDb } from '../../common/tenancy/tenant-db.service';
import { ZodPipe } from '../../common/validation/zod';
import { RequirePermission } from '../auth/auth.decorators';
import { RequireModule } from '../entitlements/entitlements.service';
import { MoneyReportsService } from './money-reports.service';
import { ReportsService } from './reports.service';

@ApiTags('reports')
@Controller('reports')
@RequireModule('reports_daily')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly tenantDb: TenantDb,
  ) {}

  @Get('daily')
  @RequirePermission('reports.daily')
  @ApiOperation({
    summary: "A location's day: takings, new members, visits, memberships ending soon",
  })
  daily(
    @Query(new ZodPipe(dailyReportQuerySchema)) query: DailyReportQuery,
    @Req() req: AppRequest,
  ): Promise<DailyReportDto> {
    return this.reports.daily(this.tenantDb.tx, staffCaller(req), query);
  }

  @Get('monthly')
  @RequirePermission('reports.daily')
  @ApiOperation({
    summary: "A location's month: takings, sales by plan, visits, memberships not renewed",
  })
  monthly(
    @Query(new ZodPipe(monthlyReportQuerySchema)) query: MonthlyReportQuery,
    @Req() req: AppRequest,
  ): Promise<MonthlyReportDto> {
    return this.reports.monthly(this.tenantDb.tx, staffCaller(req), query);
  }

  @Get('attendance-day')
  @RequirePermission('reports.daily')
  @ApiOperation({
    summary:
      "A location's day of visits: expected by training days and who came, off-schedule visitors, no-shows, long absent",
  })
  attendanceDay(
    @Query(new ZodPipe(attendanceDayQuerySchema)) query: AttendanceDayQuery,
    @Req() req: AppRequest,
  ): Promise<AttendanceDayDto> {
    return this.reports.attendanceDay(this.tenantDb.tx, staffCaller(req), query);
  }
}

/** Plan, cash desk and debt reports (docs/TZ.md F-8.2.1): the extended reports module. */
@ApiTags('reports')
@Controller('reports')
@RequireModule('reports_extended')
export class MoneyReportsController {
  constructor(
    private readonly reports: MoneyReportsService,
    private readonly tenantDb: TenantDb,
  ) {}

  @Get('plans')
  @RequirePermission('reports.financial')
  @ApiOperation({ summary: "A location's plans: holders, frozen, ending soon, sales and visits" })
  plans(
    @Query(new ZodPipe(periodReportQuerySchema)) query: PeriodReportQuery,
    @Req() req: AppRequest,
  ): Promise<PlanReportDto> {
    return this.reports.plans(this.tenantDb.tx, staffCaller(req), query);
  }

  @Get('cash')
  @RequirePermission('reports.financial')
  @ApiOperation({
    summary: "A location's takings by method, purpose and staff, refunds and cash shifts",
  })
  cash(
    @Query(new ZodPipe(periodReportQuerySchema)) query: PeriodReportQuery,
    @Req() req: AppRequest,
  ): Promise<CashReportDto> {
    return this.reports.cash(this.tenantDb.tx, staffCaller(req), query);
  }

  @Get('debts')
  @RequirePermission('reports.financial')
  @ApiOperation({ summary: 'What members owe at a location: memberships and goods, by age' })
  debts(
    @Query(new ZodPipe(debtReportQuerySchema)) query: DebtReportQuery,
    @Req() req: AppRequest,
  ): Promise<DebtReportDto> {
    return this.reports.debts(this.tenantDb.tx, staffCaller(req), query);
  }
}

/** The attendance board: part of entry control, so not behind the reports module. */
@ApiTags('reports')
@Controller('attendance')
export class AttendanceController {
  constructor(
    private readonly reports: ReportsService,
    private readonly tenantDb: TenantDb,
  ) {}

  @Get()
  @RequirePermission('access.read')
  @ApiOperation({ summary: "A location's month: who came on which day, by training group" })
  attendance(
    @Query(new ZodPipe(attendanceQuerySchema)) query: AttendanceQuery,
    @Req() req: AppRequest,
  ): Promise<AttendanceDto> {
    return this.reports.attendance(this.tenantDb.tx, staffCaller(req), query);
  }
}
