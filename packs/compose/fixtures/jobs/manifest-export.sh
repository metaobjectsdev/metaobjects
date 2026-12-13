# Parcels.manifestExport as far as the database goes, hand-written: refresh the view, then read it.
# It knows only the variables the generated service gives it.
export PGPASSWORD="$DB_PASSWORD"
psql -X -q -At -v ON_ERROR_STOP=1 -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USERNAME" -d "$DB_NAME" \
  -c "REFRESH MATERIALIZED VIEW reporting.daily_manifest_line" \
  -c "SELECT tracking_number, destination_country FROM reporting.daily_manifest_line ORDER BY 1"
