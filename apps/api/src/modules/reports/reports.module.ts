import { Module } from '@nestjs/common';
import { AccessModule } from '../access/access.module';
import { BillingModule } from '../billing/billing.module';
import { MembersModule } from '../members/members.module';
import { PlansModule } from '../plans/plans.module';
import { StaffModule } from '../staff/staff.module';
import { OrganizationModule } from '../tenancy/organization.module';
import { MoneyReportsService } from './money-reports.service';
import {
  AttendanceController,
  MoneyReportsController,
  ReportsController,
} from './reports.controller';
import { ReportsService } from './reports.service';

// Owns no tables: reports are read through the services of the modules that own the data.
@Module({
  imports: [
    AccessModule,
    BillingModule,
    MembersModule,
    PlansModule,
    StaffModule,
    OrganizationModule,
  ],
  controllers: [ReportsController, MoneyReportsController, AttendanceController],
  providers: [ReportsService, MoneyReportsService],
  exports: [ReportsService, MoneyReportsService],
})
export class ReportsModule {}
