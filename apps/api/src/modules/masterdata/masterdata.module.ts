import type { Router } from 'express';
import {
  CreateItemSchema,
  CreateLocationSchema,
  CreatePartnerSchema,
  CreateWarehouseSchema,
  ItemListQuerySchema,
  LocationListQuerySchema,
  PartnerListQuerySchema,
  UpdateItemSchema,
  UpdateLocationSchema,
  UpdatePartnerSchema,
  UpdateWarehouseSchema,
  WarehouseListQuerySchema,
} from '@wms/shared';
import type { Db } from '../../db/client.js';
import { resourceRoutes } from './common/resource-routes.js';
import { importRoutes } from './import/import.routes.js';
import { createImportService } from './import/import.service.js';
import { createItemService } from './items/item.service.js';
import { createLocationService } from './locations/location.service.js';
import { lookupRoutes } from './lookup/lookup.routes.js';
import { createLookupService } from './lookup/lookup.service.js';
import { createPartnerService } from './partners/partner.service.js';
import { createWarehouseService } from './warehouses/warehouse.service.js';

/**
 * Master data module: builds its services from the database and returns one router per
 * mount path. app.ts mounts each behind `authenticate`; the routers add the permission checks.
 */
export function masterDataRouters(db: Db): Record<string, Router> {
  return {
    '/warehouses': resourceRoutes({
      basePath: '/warehouses',
      service: createWarehouseService(db),
      schemas: {
        list: WarehouseListQuerySchema,
        create: CreateWarehouseSchema,
        update: UpdateWarehouseSchema,
      },
    }),
    '/locations': resourceRoutes({
      basePath: '/locations',
      service: createLocationService(db),
      schemas: {
        list: LocationListQuerySchema,
        create: CreateLocationSchema,
        update: UpdateLocationSchema,
      },
    }),
    '/items': resourceRoutes({
      basePath: '/items',
      service: createItemService(db),
      schemas: { list: ItemListQuerySchema, create: CreateItemSchema, update: UpdateItemSchema },
    }),
    '/partners': resourceRoutes({
      basePath: '/partners',
      service: createPartnerService(db),
      schemas: {
        list: PartnerListQuerySchema,
        create: CreatePartnerSchema,
        update: UpdatePartnerSchema,
      },
    }),
    '/lookup': lookupRoutes(createLookupService(db)),
    '/imports': importRoutes(createImportService(db)),
  };
}
