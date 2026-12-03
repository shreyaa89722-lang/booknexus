const mongoose = require("mongoose");
const path = require("path");
const fs = require("fs");

let mongodInstance = null;

const connectDB = async () => {
  const isProduction = process.env.NODE_ENV === "production";
  const uri = process.env.MONGO_URI;
  const isAtlas = uri && uri.startsWith("mongodb") && !uri.includes("127.0.0.1") && !uri.includes("localhost");

  if (!uri) {
    console.error("FATAL: MONGO_URI environment variable is not set. Cannot start without a database URI.");
    process.exit(1);
  }

  if (isAtlas) {
    try {
      console.log("Connecting to Atlas MongoDB...");
      const conn = await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 8000,
      });
      console.log(`✅ MongoDB connected: host=${conn.connection.host}, db=${conn.connection.name}`);
      return;
    } catch (err) {
      if (isProduction) {
        console.error(`FATAL: Production MongoDB Atlas connection failed: ${err.message}`);
        process.exit(1);
      }
      if (process.env.ALLOW_LOCAL_DB !== "true") {
        console.error(`FATAL: Atlas connection failed (${err.message}) and ALLOW_LOCAL_DB is not true.`);
        console.error("Refusing silent fallback to local database. Fix MONGO_URI or set ALLOW_LOCAL_DB=true to develop offline.");
        process.exit(1);
      }
      console.warn(`⚠️ Atlas connection failed (${err.message}). Falling back to local MongoDB (ALLOW_LOCAL_DB=true)...`);
    }
  } else {
    if (isProduction) {
      console.error("FATAL: MONGO_URI must point to MongoDB Atlas in production environment.");
      process.exit(1);
    }
    if (process.env.ALLOW_LOCAL_DB !== "true") {
      console.error("FATAL: MONGO_URI does not point to Atlas and ALLOW_LOCAL_DB is not true.");
      console.error("Refusing local database. Point MONGO_URI to Atlas or set ALLOW_LOCAL_DB=true to develop offline.");
      process.exit(1);
    }
  }

  // Connect to local MongoDB
  try {
    const dataDir = path.join(__dirname, "../data/db");
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    // Check if an active local instance URI was already saved
    const uriFile = path.join(__dirname, ".active_mongo_uri");
    if (fs.existsSync(uriFile)) {
      try {
        const savedUri = fs.readFileSync(uriFile, "utf8").trim();
        if (savedUri) {
          const conn = await mongoose.connect(savedUri, { serverSelectionTimeoutMS: 5000 });
          console.log(`✅ MongoDB connected: host=${conn.connection.host}, db=${conn.connection.name}`);
          return;
        }
      } catch (err) {
        console.warn(`⚠️ Connect to savedUri ${uriFile} failed: ${err.message}`);
        // Saved URI instance no longer reachable, proceed to start new instance
      }
    }

    // Try connecting to standard 27017 local mongo instance first
    try {
      const conn = await mongoose.connect("mongodb://127.0.0.1:27017/bookhive", {
        serverSelectionTimeoutMS: 5000,
      });
      console.log(`✅ MongoDB connected: host=${conn.connection.host}, db=${conn.connection.name}`);
      fs.writeFileSync(uriFile, "mongodb://127.0.0.1:27017/bookhive", "utf8");
      return;
    } catch (e) {
      // No instance running on 27017 yet, spin one up
    }

    const { MongoMemoryServer } = require("mongodb-memory-server");
    try {
      mongodInstance = await MongoMemoryServer.create({
        instance: {
          port: 27017,
          dbPath: dataDir,
          storageEngine: "wiredTiger",
        },
      });
    } catch (memErr) {
      console.warn(`⚠️ Port 27017 unavailable (${memErr.message}). Spawning with dynamic port...`);
      mongodInstance = await MongoMemoryServer.create({
        instance: {
          dbPath: dataDir,
          storageEngine: "wiredTiger",
        },
      });
    }

    let localUri = mongodInstance.getUri();
    if (!localUri.endsWith("/")) localUri += "/";
    localUri += "bookhive";
    const conn = await mongoose.connect(localUri, {
      serverSelectionTimeoutMS: 5000,
    });
    console.log(`✅ MongoDB connected: host=${conn.connection.host}, db=${conn.connection.name}`);
    fs.writeFileSync(uriFile, localUri, "utf8");

  } catch (error) {
    console.error(`❌ Local MongoDB connection error: ${error.message}`);
  }
};

// Graceful cleanup
process.on("SIGINT", async () => {
  await mongoose.disconnect();
  if (mongodInstance) {
    await mongodInstance.stop();
  }
  process.exit(0);
});

module.exports = connectDB;
