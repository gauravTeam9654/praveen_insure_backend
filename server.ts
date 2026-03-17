import express from "express";
import path from "path";
import fs from "fs";
import multer from "multer";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = process.env.DATA_DIR || __dirname;
const UPLOADS_DIR = path.join(DATA_DIR, "uploads", "claims");
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const DB_FILE = path.join(DATA_DIR, "db.json");
if (!fs.existsSync(DB_FILE)) {
  fs.writeFileSync(DB_FILE, JSON.stringify({
    users: [
      { id: 1, name: "Super Admin", email: "superadmin@example.com", password: "password", role: "Super Admin", createdDate: new Date() },
      { id: 2, name: "Admin User", email: "admin@example.com", password: "password", role: "Admin", createdDate: new Date() },
      { id: 3, name: "John Doe", email: "user@example.com", password: "password", role: "User", createdDate: new Date() }
    ],
    claims: [],
    documents: [],
    chats: [],
    policyDocuments: []
  }, null, 2));
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = file.fieldname === 'policyFiles' ? path.join(UPLOADS_DIR, 'policies') : UPLOADS_DIR;
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + "-" + file.originalname);
  },
});

const upload = multer({ storage });

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());
  app.use("/uploads", express.static(path.join(DATA_DIR, "uploads")));

  // Helper to read/write DB
  const readDB = () => {
    const data = JSON.parse(fs.readFileSync(DB_FILE, "utf-8"));
    // Ensure all collections exist (migration for existing db.json)
    if (!data.users) data.users = [];
    if (!data.claims) data.claims = [];
    if (!data.documents) data.documents = [];
    if (!data.chats) data.chats = [];
    if (!data.policyDocuments) data.policyDocuments = [];
    return data;
  };
  const writeDB = (data: any) => fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));

  // Auth Routes
  app.post("/api/register", (req, res) => {
    const { name, email, password, role } = req.body;
    const db = readDB();
    if (db.users.find((u: any) => u.email === email)) {
      return res.status(400).json({ message: "User already exists" });
    }
    const newUser = { id: Date.now(), name, email, password, role: role || "User", createdDate: new Date() };
    db.users.push(newUser);
    writeDB(db);
    res.json(newUser);
  });

  app.post("/api/login", (req, res) => {
    const { email, password } = req.body;
    const db = readDB();
    const user = db.users.find((u: any) => u.email === email && u.password === password);
    if (!user) {
      return res.status(401).json({ message: "Invalid credentials" });
    }
    res.json(user);
  });

  app.get("/api/users", (req, res) => {
    const db = readDB();
    const { role } = req.query;

    if (role !== 'Super Admin') {
      return res.status(403).json({ message: "Forbidden" });
    }

    // Return users without passwords
    const users = db.users.map(({ password, ...u }: any) => u);
    res.json(users);
  });

  app.delete("/api/users/:id", (req, res) => {
    const db = readDB();
    const { role } = req.query;

    if (role !== 'Super Admin') {
      return res.status(403).json({ message: "Forbidden" });
    }

    const userId = parseInt(req.params.id);
    // Prevent deleting the last Super Admin or yourself (optional but good)
    const userToDelete = db.users.find((u: any) => u.id === userId);
    if (userToDelete && userToDelete.role === 'Super Admin') {
      const superAdminCount = db.users.filter((u: any) => u.role === 'Super Admin').length;
      if (superAdminCount <= 1) {
        return res.status(400).json({ message: "Cannot delete the last Super Admin" });
      }
    }

    db.users = db.users.filter((u: any) => u.id !== userId);
    writeDB(db);
    res.json({ message: "User deleted successfully" });
  });

  // Claims Routes
  app.get("/api/claims", (req, res) => {
    const db = readDB();
    const { userId, role } = req.query;
    let filteredClaims = db.claims;

    if (role === 'User') {
      filteredClaims = db.claims.filter((c: any) => c.userId === parseInt(userId as string));
    } else if (role === 'Admin') {
      // Admin sees only what they uploaded (assuming they uploaded for users)
      // Or in this context, maybe Admin sees all but we need to track who uploaded?
      // For claims, usually users upload. Admins approve.
      // The requirement says: "admin can see only which is uploaded by them"
      // Let's assume this applies to Policy Documents primarily, but for claims
      // we'll keep it as Admin sees all for now, or filter if we add 'uploadedBy' to claims.
      // Actually, let's stick to the prompt's logic for all records if possible.
      filteredClaims = db.claims.filter((c: any) => c.uploadedBy === parseInt(userId as string) || c.userId === parseInt(userId as string));
    }
    // Super Admin sees all

    res.json(filteredClaims);
  });

  app.get("/api/claims/:id", (req, res) => {
    const db = readDB();
    const claim = db.claims.find((c: any) => c.claimId === parseInt(req.params.id));
    if (!claim) return res.status(404).json({ message: "Claim not found" });

    const docs = db.documents.filter((d: any) => d.claimId === claim.claimId);
    res.json({ ...claim, documents: docs });
  });

  app.post("/api/claims", upload.array("documents"), (req, res) => {
    const db = readDB();
    const { userId, policyNumber, claimType, claimAmount, claimDate, description, hospitalDetails, bankDetails, uploadedBy } = req.body;

    const newClaim = {
      claimId: Date.now(),
      userId: parseInt(userId),
      policyNumber,
      claimType,
      claimAmount: parseFloat(claimAmount),
      claimDate,
      description,
      hospitalDetails,
      bankDetails,
      status: "Pending",
      createdDate: new Date(),
      remarks: "",
      uploadedBy: uploadedBy ? parseInt(uploadedBy) : parseInt(userId)
    };

    db.claims.push(newClaim);

    const files = req.files as Express.Multer.File[];
    if (files) {
      files.forEach(file => {
        db.documents.push({
          id: Date.now() + Math.random(),
          claimId: newClaim.claimId,
          filePath: `/uploads/claims/${file.filename}`,
          fileName: file.originalname,
          uploadedDate: new Date()
        });
      });
    }

    writeDB(db);
    res.json(newClaim);
  });

  // Policy Documents Routes
  app.get("/api/policies", (req, res) => {
    const db = readDB();
    const { userId, role } = req.query;
    let filtered = db.policyDocuments;

    if (role === 'User') {
      filtered = db.policyDocuments.filter((p: any) => p.userId === parseInt(userId as string));
    } else if (role === 'Admin') {
      filtered = db.policyDocuments.filter((p: any) => p.uploadedBy === parseInt(userId as string));
    }
    // Super Admin sees all

    res.json(filtered);
  });

  app.post("/api/policies", upload.array("policyFiles"), (req, res) => {
    const db = readDB();
    const { userId, userName, userAddress, otherDetails, uploadedBy } = req.body;

    const newPolicy = {
      id: Date.now(),
      userId: parseInt(userId),
      userName,
      userAddress,
      otherDetails,
      uploadedBy: parseInt(uploadedBy),
      createdDate: new Date(),
      files: [] as any[]
    };

    const files = req.files as Express.Multer.File[];
    if (files) {
      files.forEach(file => {
        newPolicy.files.push({
          id: Date.now() + Math.random(),
          filePath: `/uploads/claims/policies/${file.filename}`,
          fileName: file.originalname,
          uploadedDate: new Date()
        });
      });
    }

    db.policyDocuments.push(newPolicy);
    writeDB(db);
    res.json(newPolicy);
  });

  app.post("/api/claims/approve", (req, res) => {
    const { claimId, remarks } = req.body;
    const db = readDB();
    const index = db.claims.findIndex((c: any) => c.claimId === parseInt(claimId));
    if (index === -1) return res.status(404).json({ message: "Claim not found" });

    db.claims[index].status = "Approved";
    db.claims[index].remarks = remarks;
    writeDB(db);
    res.json(db.claims[index]);
  });

  app.post("/api/claims/reject", (req, res) => {
    const { claimId, remarks } = req.body;
    const db = readDB();
    const index = db.claims.findIndex((c: any) => c.claimId === parseInt(claimId));
    if (index === -1) return res.status(404).json({ message: "Claim not found" });

    db.claims[index].status = "Rejected";
    db.claims[index].remarks = remarks;
    writeDB(db);
    res.json(db.claims[index]);
  });

  app.delete("/api/claims/:id", (req, res) => {
    const db = readDB();
    db.claims = db.claims.filter((c: any) => c.claimId !== parseInt(req.params.id));
    db.documents = db.documents.filter((d: any) => d.claimId !== parseInt(req.params.id));
    writeDB(db);
    res.json({ message: "Claim deleted" });
  });

  // Chat Routes
  app.get("/api/chats", (req, res) => {
    const db = readDB();
    const { userId, role } = req.query;
    let filtered = db.chats;

    if (role === 'User') {
      filtered = db.chats.filter((c: any) => c.userId === parseInt(userId as string));
    } else if (role === 'Admin') {
      // Admins see chats they are involved in or all? 
      // Usually, Admins see all for support monitoring, but the prompt says 
      // "admin can see only which is uploaded by them". 
      // For chats, it's user-bot. Let's assume Admins see all for support purposes 
      // unless specified otherwise. But to be safe and follow the pattern:
      // filtered = db.chats.filter((c: any) => c.uploadedBy === parseInt(userId as string));
      // Actually, chats don't have 'uploadedBy'. Let's allow Admins to see all chats for now 
      // as they are "Support Logs".
    }
    res.json(filtered);
  });

  app.post("/api/chat", (req, res) => {
    const { userId, userName, query, response } = req.body;
    const db = readDB();
    const newChat = {
      id: Date.now(),
      userId,
      userName,
      query,
      response,
      timestamp: new Date()
    };
    db.chats.push(newChat);
    writeDB(db);
    res.json(newChat);
  });

  // CORS middleware for connecting frontend and backend securely locally
  app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept");
    res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    if (req.method === "OPTIONS") {
      return res.sendStatus(200);
    }
    next();
  });

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
