import { Module } from '@nestjs/common';
import { AuditPartitionsJob } from './audit-partitions.job';
import { AuditSearchService } from './audit-search.service';
import { BreakGlassReviewController } from './break-glass-review.controller';
import { BreakGlassReviewService } from './break-glass-review.service';
import { BreakGlassService } from './break-glass.service';
import { ConsentService } from './consent.service';

@Module({
  controllers: [BreakGlassReviewController],
  providers: [
    AuditPartitionsJob,
    AuditSearchService,
    BreakGlassReviewService,
    BreakGlassService,
    ConsentService,
  ],
  exports: [AuditSearchService, BreakGlassService, ConsentService],
})
export class PrivacyModule {}
