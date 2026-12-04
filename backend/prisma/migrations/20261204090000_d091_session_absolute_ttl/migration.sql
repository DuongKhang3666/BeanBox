-- D-091 (PH-02): trần tuyệt đối của phiên. Mỗi refresh token mang thời điểm tạo chuỗi (family) để
-- chuỗi không sống quá SESSION_ABSOLUTE_TTL dù được xoay vòng liên tục.
ALTER TABLE "RefreshToken" ADD COLUMN "familyCreatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill: dòng cũ lấy thời điểm tạo sớm nhất còn lưu của cùng family (cleanup có thể đã xóa token đầu
-- chuỗi nên đây là cận trên của tuổi thật; phiên cũ không bị rút ngắn bất ngờ hơn mức đã có).
UPDATE "RefreshToken" r
SET "familyCreatedAt" = f."firstCreatedAt"
FROM (
  SELECT "familyId", MIN("createdAt") AS "firstCreatedAt"
  FROM "RefreshToken"
  GROUP BY "familyId"
) f
WHERE r."familyId" = f."familyId";
