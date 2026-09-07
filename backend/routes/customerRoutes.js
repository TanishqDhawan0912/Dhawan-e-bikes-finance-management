const express = require("express");
const { safe } = require("./_safeHandler");
const {
  upsertCustomer,
  updateCustomer,
  deleteCustomer,
  getCustomers,
  getCustomerHistoryById,
  updateCustomerType,
  updateScootyModel,
} = require("../controllers/customerController");

const router = express.Router();

router.route("/").post(safe(upsertCustomer)).get(safe(getCustomers));
router.route("/:id").put(safe(updateCustomer)).delete(safe(deleteCustomer));
router.route("/:id/history").get(safe(getCustomerHistoryById));
router.route("/:id/type").patch(safe(updateCustomerType));
router.route("/:id/model").patch(safe(updateScootyModel));

module.exports = router;
