process.env.NODE_ENV = "test";
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/whatsapp_test";
process.env.JWT_SECRET = "test-secret-test-secret-test-secret-123456";
process.env.LOGIN_RATE_LIMIT = process.env.LOGIN_RATE_LIMIT ?? "1000";
process.env.ENCRYPTION_KEY = "test-encryption-key-test-encryption-key-0";
