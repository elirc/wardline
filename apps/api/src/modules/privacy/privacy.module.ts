import { Module } from '@nestjs/common';
import { BreakGlassService } from './break-glass.service';
import { ConsentService } from './consent.service';

@Module({
  providers: [BreakGlassService, ConsentService],
  exports: [BreakGlassService, ConsentService],
})
export class PrivacyModule {}
