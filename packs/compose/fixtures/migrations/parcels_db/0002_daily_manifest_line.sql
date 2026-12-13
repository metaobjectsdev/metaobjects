-- Hand-written: nothing generates a materialized view. The live test holds its name and columns to
-- the model's DailyManifestLine. It is empty until a role that may refresh it does.
CREATE MATERIALIZED VIEW reporting.daily_manifest_line AS
  SELECT tracking_number, destination_country, weight_kg, ship_date FROM app.shipments;
