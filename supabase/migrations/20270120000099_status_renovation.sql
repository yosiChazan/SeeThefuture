-- A property being renovated and strengthened (decision 252): not rentable meanwhile, like one
-- under construction.
alter type app.property_status add value if not exists 'renovation' after 'under_construction';
