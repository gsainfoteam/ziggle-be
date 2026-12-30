CREATE TABLE "campus_access_policy" (
  "id" INTEGER NOT NULL DEFAULT 1,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "starts_at" TIMESTAMP(3) NOT NULL,
  "email_issued_at" TIMESTAMP(3) NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "updated_by" UUID NOT NULL,
  CONSTRAINT "campus_access_policy_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "campus_access_policy_singleton" CHECK ("id" = 1),
  CONSTRAINT "campus_access_policy_dates" CHECK ("starts_at" < "email_issued_at" + INTERVAL '7 days')
);
