-- Run as the role that owns the database. Written by the reference migration helper from Shipment.
CREATE SCHEMA IF NOT EXISTS "app";

CREATE TABLE "app"."shipments" (
  "id" UUID NOT NULL,
  "tracking_number" TEXT NOT NULL,
  "recipient_name" TEXT NOT NULL,
  "destination_country" VARCHAR(2) NOT NULL,
  "weight_kg" DOUBLE PRECISION,
  "ship_date" DATE,
  CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);
