const Customer = require("../models/Customer");
const Jobcard = require("../models/Jobcard");

function cleanText(input) {
  return String(input || "").trim();
}

function normalizeMobile(input) {
  const digits = String(input || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length > 10) return digits.slice(-10);
  return digits;
}

// Lowercased/whitespace-collapsed name paired with mobile to uniquely identify a customer.
function normalizeName(input) {
  return String(input || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

  const normalizePlace = normalizeName;

function escapeRegex(input) {
  return String(input).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildMobileRegex(mobileNormalized) {
  if (!mobileNormalized) return null;
  return new RegExp(mobileNormalized.split("").join("\\D*"));
}

function readWarrantyFields(payload) {
  const warrantyStatus = String(payload?.warrantyStatus || "none")
    .trim()
    .toLowerCase();
  const warrantyDate = cleanText(payload?.warrantyDate);
  if (!["none", "warranty"].includes(warrantyStatus)) {
    return { error: "Invalid warranty status" };
  }
  return {
    warrantyStatus,
    warrantyDate,
  };
}

async function getCustomerJobcards(customer, { lightweight = false } = {}) {
  const or = [{ customer: customer._id }];

  const mobileRegex = buildMobileRegex(customer.mobileNormalized);
  if (mobileRegex) {
    or.push({ mobile: { $regex: mobileRegex } });
  }

  if (customer.name && customer.place) {
    or.push({
      customerName: new RegExp(`^${escapeRegex(customer.name)}$`, "i"),
      place: new RegExp(`^${escapeRegex(customer.place)}$`, "i"),
    });
  }

  const historyFilter = or.length === 1 ? or[0] : { $or: or };

  let query = Jobcard.find(historyFilter).sort({ createdAt: -1 });
  if (lightweight) {
    query = query
      .select(
        "jobcardNumber date warrantyType warrantyDate ebikeDetails jobcardType status totalAmount pendingAmount",
      )
      .lean();
  } else {
    query = query
      .populate("parts.spareId", "name sku")
      .populate("customer", "name place mobile mobileNormalized");
  }
  const jobcards = await query;

  const missingCustomerIds = jobcards
    .filter((j) => !j.customer)
    .map((j) => j._id);

  if (missingCustomerIds.length > 0) {
    await Jobcard.updateMany(
      { _id: { $in: missingCustomerIds } },
      { $set: { customer: customer._id } },
    );
  }

  return jobcards;
}

// @desc    Create or update customer by mobile number
// @route   POST /api/customers
// @access  Public
const upsertCustomer = async (req, res) => {
  try {
    const name = cleanText(req.body?.name);
    const place = cleanText(req.body?.place);
    const mobile = cleanText(req.body?.mobile);
    const customerType = String(req.body?.customerType || "green")
      .trim()
      .toLowerCase();
    const warranty = readWarrantyFields(req.body);
    if (warranty.error) {
      return res.status(400).json({ message: warranty.error });
    }
    if (!["green", "red", "black"].includes(customerType)) {
      return res.status(400).json({ message: "Invalid customer type" });
    }
    const mobileNormalized = normalizeMobile(mobile);
    const nameNormalized = normalizeName(name);

    if (!name || !place || !mobileNormalized) {
      return res.status(400).json({
        message: "name, place and mobile are required",
      });
    }

    // Match on both name and mobile so different people sharing a mobile
    // number (e.g. a family) are kept as distinct customer records.
    const customer = await Customer.findOneAndUpdate(
      { mobileNormalized, nameNormalized },
      {
        $set: {
          name,
          place,
          placeNormalized: normalizePlace(place),
          mobile,
          mobileNormalized,
          nameNormalized,
          customerType,
          warrantyStatus: warranty.warrantyStatus,
          warrantyDate: warranty.warrantyDate,
          scootyModel: cleanText(req.body?.scootyModel),
        },
      },
      {
        new: true,
        upsert: true,
        setDefaultsOnInsert: true,
        runValidators: true,
      },
    );

    const jobcards = await getCustomerJobcards(customer);

    res.status(201).json({
      customer,
      totalJobcards: jobcards.length,
      jobcards,
    });
  } catch (error) {
    console.error("Error upserting customer:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

// @desc    Get customer list
// @route   GET /api/customers
// @access  Public
const getCustomers = async (req, res) => {
  try {
    const { search } = req.query;
    const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
    const filter = {};

    if (search) {
      const normalizedSearch = normalizeName(search);
      const mobileDigits = normalizeMobile(search);
      const searchRegex = new RegExp(`^${escapeRegex(normalizedSearch)}`);
      filter.$or = [
        { nameNormalized: searchRegex },
        { placeNormalized: searchRegex },
      ];
      if (mobileDigits) {
        filter.$or.push({ mobileNormalized: new RegExp(`^${escapeRegex(mobileDigits)}`) });
      }
    }

    const customers = await Customer.find(filter)
      .select("_id name place mobile customerType warrantyStatus warrantyDate scootyModel createdAt")
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit + 1)
      .lean();
    const hasMore = customers.length > limit;
    customers.splice(limit);

    if (hasPagination) {
      return res.json({ customers, page, limit, hasMore });
    }

    // Preserve the legacy array response for older API consumers.
    res.json(customers);
  } catch (error) {
    console.error("Error getting customers:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

const updateCustomer = async (req, res) => {
  try {
    const name = cleanText(req.body?.name);
    const place = cleanText(req.body?.place);
    const mobile = cleanText(req.body?.mobile);
    const warranty = readWarrantyFields(req.body);
    if (warranty.error) {
      return res.status(400).json({ message: warranty.error });
    }
    const mobileNormalized = normalizeMobile(mobile);
    const nameNormalized = normalizeName(name);

    if (!name || !place || !mobileNormalized) {
      return res.status(400).json({
        message: "name, place and mobile are required",
      });
    }

    const customer = await Customer.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          name,
          place,
          placeNormalized: normalizePlace(place),
          mobile,
          mobileNormalized,
          nameNormalized,
          warrantyStatus: warranty.warrantyStatus,
          warrantyDate: warranty.warrantyDate,
          scootyModel: cleanText(req.body?.scootyModel),
        },
      },
      { new: true, runValidators: true },
    );
    if (!customer) {
      return res.status(404).json({ message: "Customer not found" });
    }

    res.json({ customer });
  } catch (error) {
    console.error("Error updating customer:", error);
    if (error?.code === 11000) {
      return res.status(409).json({
        message: "A customer with this name and mobile already exists",
      });
    }
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

const deleteCustomer = async (req, res) => {
  try {
    const customer = await Customer.findByIdAndUpdate(
      req.params.id,
      { $set: { isDeleted: true } },
      { new: true },
    );
    if (!customer) {
      return res.status(404).json({ message: "Customer not found" });
    }

    res.json({ success: true, message: "Customer deleted successfully" });
  } catch (error) {
    console.error("Error deleting customer:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

// @desc    Get customer by id with full jobcard history
// @route   GET /api/customers/:id/history
// @access  Public
const getCustomerHistoryById = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) {
      return res.status(404).json({ message: "Customer not found" });
    }

    const jobcards = await getCustomerJobcards(customer);

    res.json({
      customer,
      totalJobcards: jobcards.length,
      jobcards,
    });
  } catch (error) {
    console.error("Error getting customer history:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

const updateCustomerType = async (req, res) => {
  try {
    const customerType = String(req.body?.customerType || "")
      .trim()
      .toLowerCase();
    if (!["green", "red", "black"].includes(customerType)) {
      return res.status(400).json({ message: "Invalid customer type" });
    }

    const customer = await Customer.findByIdAndUpdate(
      req.params.id,
      { $set: { customerType } },
      { new: true, runValidators: true },
    );
    if (!customer) {
      return res.status(404).json({ message: "Customer not found" });
    }
    res.json({ customer });
  } catch (error) {
    console.error("Error updating customer type:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

const updateScootyModel = async (req, res) => {
  try {
    const scootyModel = cleanText(req.body?.scootyModel);
    const customer = await Customer.findByIdAndUpdate(
      req.params.id,
      { $set: { scootyModel } },
      { new: true, runValidators: true },
    );
    if (!customer) {
      return res.status(404).json({ message: "Customer not found" });
    }
    res.json({ customer });
  } catch (error) {
    console.error("Error updating scooty model:", error);
    res.status(500).json({ message: "Server error", error: error.message });
  }
};

module.exports = {
  upsertCustomer,
  updateCustomer,
  deleteCustomer,
  getCustomers,
  getCustomerJobcards,
  getCustomerHistoryById,
  updateCustomerType,
  updateScootyModel,
};
