import { z } from "zod";

const coordinate = z.coerce.number().finite();
const searchQuery = z.string().trim().min(2).max(200);

export const searchPlacesSchema = z
  .object({
    q: searchQuery,
    limit: z.coerce.number().int().min(1).max(10).default(5),
    latitude: coordinate.min(-90).max(90).optional(),
    longitude: coordinate.min(-180).max(180).optional(),
  })
  .refine(
    (value) =>
      (value.latitude === undefined) === (value.longitude === undefined),
    { message: "Both proximity coordinates are required" },
  );

export const reverseGeocodeSchema = z.object({
  latitude: coordinate.min(-90).max(90),
  longitude: coordinate.min(-180).max(180),
});
