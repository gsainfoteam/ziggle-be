import { SetMetadata } from '@nestjs/common';
import { CAMPUS_READ } from '../constants/campus-access.constants';

export const CampusRead = () => SetMetadata(CAMPUS_READ, true);
