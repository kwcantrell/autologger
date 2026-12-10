CREATE TABLE "documents"."host_requests" (
	"host" text PRIMARY KEY NOT NULL,
	"last_request_at" timestamp with time zone NOT NULL
);
