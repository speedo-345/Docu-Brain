import math
from app.core.config import config
from langchain_text_splitters import RecursiveCharacterTextSplitter
from threading import Lock
from app.ingestion_pipeline.file_parser import PdfLimitError


# class VectorBrain:
#     def __init__(self):
#         print("Loading AI Model...(This happens only once)")
#         #1. Load the AI Model
#         #This donwloads a small, free model from HuggingFace
#         self.model= SentenceTransformer('all-MiniLM-L6-v2')
    
#     def convert_text_to_vector(self, text: str):
#         #turn text into numpy array
#         vector= self.model.encode(text)
        
#         # because databases cannot store numpy array it is converted to a python list
#         return vector.tolist()
    
#     def convert_batch(self, texts: list):
        
#         vectors= self.model.encode(texts)
#         return vectors.tolist()
class VectorBrain:
    def __init__(self):

        print(f"[*] Loading Embedding Model: {config.EMBEDDING_MODEL}")
        if config.EMBEDDING_PROVIDER == "gemini":
            from google import genai
            self.model = genai.Client(api_key=config.GEMINI_API_KEY)
        else:
            from sentence_transformers import SentenceTransformer
            self.model = SentenceTransformer(config.EMBEDDING_MODEL)
        self._model_lock = Lock()

    def split_documents(self, documents):
        """
        Implements Small-to-Big (Parent-Child) chunking.
        Documents are split into large Parent chunks (for LLM context).
        Parents are then split into small Child chunks (for accurate retrieval).
        The child chunk holds the parent's text in its metadata.
        """
        import uuid
        parent_splitter = RecursiveCharacterTextSplitter(
            chunk_size=2000,
            chunk_overlap=200,
            separators=["\n\n\n", "\n\n", "\n", ". ", " ", ""]
        )
        
        child_splitter = RecursiveCharacterTextSplitter(
            chunk_size=400,
            chunk_overlap=50,
            separators=["\n\n", "\n", ". ", " ", ""]
        )

        final_child_chunks = []
        for doc in documents:
            page_val = doc.metadata.get("page_number", 1)
            
            # 1. Split into large parent chunks
            parent_splits = parent_splitter.split_text(doc.page_content)
            
            for parent_text in parent_splits:
                if not parent_text.strip():
                    continue
                    
                parent_id = f"parent_{uuid.uuid4().hex[:8]}"
                
                # 2. Split parent into small child chunks
                child_splits = child_splitter.split_text(parent_text)
                
                for child_text in child_splits:
                    if child_text.strip():
                        if len(final_child_chunks) >= config.MAX_PDF_CHUNKS:
                            raise PdfLimitError("This PDF produces too many chunks. Split it into smaller PDFs.")
                        # We store the parent text right in the child's metadata 
                        # so we don't need a separate DB for retrieval!
                        final_child_chunks.append({
                            "text": child_text.strip(),
                            "metadata": {
                                "page_number": page_val,
                                "parent_id": parent_id,
                                "parent_text": parent_text.strip()
                            }
                        })

        return final_child_chunks


    def convert_batch(self, texts: list, task_type="RETRIEVAL_DOCUMENT"):
        # Query and ingestion embeddings share a single model instance.
        with self._model_lock:
            if config.EMBEDDING_PROVIDER == "gemini":
                from google.genai import types
                vectors = []
                for start in range(0, len(texts), config.EMBEDDING_BATCH_SIZE):
                    batch = texts[start:start + config.EMBEDDING_BATCH_SIZE]
                    response = self.model.models.embed_content(
                        model=config.EMBEDDING_MODEL, contents=batch,
                        config=types.EmbedContentConfig(
                            task_type=task_type, output_dimensionality=config.EMBEDDING_DIMENSION)
                    )
                    if len(response.embeddings or []) != len(batch):
                        raise ValueError("Embedding count mismatch")
                    for item in response.embeddings:
                        values = item.values or []
                        if len(values) != config.EMBEDDING_DIMENSION or not all(math.isfinite(x) for x in values):
                            raise ValueError("Invalid cloud embedding")
                        norm = math.sqrt(sum(x*x for x in values))
                        if not norm:
                            raise ValueError("Empty cloud embedding")
                        vectors.append([x/norm for x in values])
                return vectors
            vectors = self.model.encode(texts, batch_size=config.EMBEDDING_BATCH_SIZE, show_progress_bar=False)
        return vectors.tolist()
